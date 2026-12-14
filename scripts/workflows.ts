import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";

const {values,positionals} = parseArgs({allowPositionals:true,options:{
  list:{type:"string"},after:{type:"string"},
  apply:{type:"boolean"}, "dry-run":{type:"boolean"}, key:{type:"string"},
  package:{type:"string"},kind:{type:"string"},version:{type:"string"},
}});
const [type="health",id] = positionals;
const preview = !values.apply;
if ((type!=="health" && (values.list || values.after)) || (values.after && !values.list) || positionals.length>2 || (values.apply && values["dry-run"]) ||
    (type==="health" ? id || values.apply : !["job","review","resource"].includes(type) || !id) ||
    (type==="resource" && (!values.package || !values.kind || (values.kind!=="metrics" && !values.version))) ||
    (!preview && !values.key)) {
  throw Error("Expected health or job|review|resource ID [--package NAME --kind KIND --version VERSION] [--dry-run | --apply --key KEY]");
}
const token=process.env.DEEPLINKX_VISIBILITY_ADMIN_TOKEN;
if (!token) throw Error("Set DEEPLINKX_VISIBILITY_ADMIN_TOKEN first.");
const base="https://deeplinkx-visibility.parham-dev.workers.dev/api/v1/admin/workflows";
const url = new URL(type==="health" ? base : base+"/recover");
if (values.list) url.searchParams.set("list",values.list);
if (values.after) url.searchParams.set("after",values.after);
const response=await fetch(url,{
  method:type==="health"?"GET":"POST",redirect:"error",signal:AbortSignal.timeout(60_000),
  headers:{authorization:"Bearer "+token,"content-type":"application/json","idempotency-key":values.key ?? randomUUID()},
  body:type==="health"?undefined:JSON.stringify({type,id,dry_run:preview,package_name:values.package,kind:values.kind,version:values.version??""}),
});
if (!response.ok) throw Error("Workflow request failed with HTTP "+response.status);
console.log(JSON.stringify(await response.json(),null,2));
