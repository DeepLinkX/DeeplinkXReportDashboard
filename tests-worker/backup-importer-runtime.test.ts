import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import importer from "../scripts/d1-backup-importer/worker.js";

const token = "test-import-token";
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
};
async function digest(value: unknown): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stable(value)));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

beforeAll(async () => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));

describe("temporary D1 backup importer", () => {
  it("replaces the migration-seeded system state with the frozen snapshot row", async () => {
    const payload = {
      table: "system_state",
      columns: ["key", "value_json", "updated_at"],
      rows: [["retention", "{\"retain_raw\":false,\"pause_full\":true,\"capacity_ratio\":0.25}", "2026-09-22T00:00:00Z"]],
    };
    const source_sha256 = await digest(payload);
    const response = await importer.fetch(new Request("https://import.test/chunks", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...payload, chunk_id: "test-retention-seed", source_sha256 }),
    }), { DB: env.DB, IMPORT_TOKEN: token }, {} as ExecutionContext);

    expect(response.status).toBe(200);
    expect(await env.DB.prepare("SELECT value_json,updated_at FROM system_state WHERE key='retention'")
      .first<{ value_json: string; updated_at: string }>()).toEqual({
        value_json: "{\"retain_raw\":false,\"pause_full\":true,\"capacity_ratio\":0.25}",
        updated_at: "2026-09-22T00:00:00Z",
      });
  });

  it("imports one bounded chunk once and rejects conflicting reuse", async () => {
    const payload = { table: "system_state", columns: ["key", "value_json", "updated_at"], rows: [["import-test", "{}", "2026-09-25T00:00:00Z"]] };
    const source_sha256 = await digest(payload);
    const body = { ...payload, chunk_id: "test-system-state-1", source_sha256 };
    const request = () => new Request("https://import.test/chunks", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const first = await importer.fetch(request(), { DB: env.DB, IMPORT_TOKEN: token }, {} as ExecutionContext);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ status: "imported", rows: 1, chunk_id: body.chunk_id });
    const duplicate = await importer.fetch(request(), { DB: env.DB, IMPORT_TOKEN: token }, {} as ExecutionContext);
    expect(await duplicate.json()).toMatchObject({ status: "already_imported", rows: 1 });

    const conflictPayload = { ...payload, rows: [["import-test", "changed", "2026-09-25T00:00:00Z"]] };
    const conflictHash = await digest(conflictPayload);
    const conflict = await importer.fetch(new Request("https://import.test/chunks", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...conflictPayload, chunk_id: body.chunk_id, source_sha256: conflictHash }),
    }), { DB: env.DB, IMPORT_TOKEN: token }, {} as ExecutionContext);
    expect(conflict.status).toBe(409);
    expect(await env.DB.prepare("SELECT value_json FROM system_state WHERE key='import-test'").first<{ value_json: string }>())
      .toMatchObject({ value_json: "{}" });
  });

  it("requires the import secret and rejects unlisted tables", async () => {
    const request = new Request("https://import.test/chunks", { method: "POST", body: "{}" });
    expect((await importer.fetch(request, { DB: env.DB, IMPORT_TOKEN: token }, {} as ExecutionContext)).status).toBe(401);
    const forbidden = await importer.fetch(new Request("https://import.test/chunks", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ chunk_id: "bad", source_sha256: "a".repeat(64), table: "d1_migrations", columns: ["name"], rows: [["evil"]] }),
    }), { DB: env.DB, IMPORT_TOKEN: token }, {} as ExecutionContext);
    expect(forbidden.status).toBe(400);
  });
});

it("matches the current exportable schema and restores review data, priorities and verified chunks", async () => {
  const { TABLES } = await import("../scripts/d1-backup-importer/worker.js");
  const { loadReportArtifactContent } = await import("../src/worker/artifacts.js");
  const { sha256Hex } = await import("../src/shared/catalog.js");
  const names = await env.DB.prepare(`SELECT name FROM sqlite_schema WHERE type='table'
    AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE '_cf_%' AND name!='backup_import_receipts'`).all<{name:string}>();
  expect(new Set(names.results.map(row=>row.name))).toEqual(TABLES);
  async function restore(table:string, row:Record<string,unknown>) {
    const payload={table,columns:Object.keys(row),rows:[Object.values(row)]};
    const body=JSON.stringify({...payload,source_sha256:await digest(payload),chunk_id:"restore-"+table});
    for(const status of ["imported","already_imported"]) {
      const request=new Request("https://import.test/chunks",{method:"POST",headers:{authorization:"Bearer "+token},body});
      const response=await importer.fetch(request,{DB:env.DB,IMPORT_TOKEN:token},{} as ExecutionContext);
      expect(await response.json(),table).toMatchObject({status});
    }
  }
  const date="2026-11-01";
  const member={operation_id:"review-test",package_name:"restore_me"};
  await restore("competitor_registry",{package_name:member.package_name,first_seen_at:date,updated_at:date,review_priority_score:75.3,review_priority_json:'{"score":75.3}'});
  await restore("competitor_review_policies",{package_name:member.package_name,state:"active",scope:"test",policy_version:"1",semantic_fingerprint:"fp",metadata_json:"{}",documentation_text:"abc",decision_json:"{}",product_commit:"a",reason:"test",reviewed_by:"test",confirmed_at:date});
  await restore("review_operations",{id:member.operation_id,idempotency_key:"restore",request_hash:"test",product_commit:"a",policy_version:"1",scope:"test",evidence_mode:"cloudflare_only",created_at:date,updated_at:date});
  await restore("review_operation_packages",{...member,disposition:"reuse",relationship:"direct",updated_at:date});
  await restore("review_operation_resources",{...member,kind:"metrics",status:"reused"});
  await restore("review_operation_questions",{...member,question_key:"q",lane:"test",question:"test"});
  await restore("review_operation_receipts",{operation_id:member.operation_id,receipt_key:"r",request_hash:"hash",created_at:date});
  await restore("review_operation_events",{operation_id:member.operation_id,event_key:"e"});
  await restore("review_operation_artifacts",{operation_id:member.operation_id,format:"json",chunk_index:0,content:"{}",content_hash:await sha256Hex("{}"),created_at:date});
  await restore("catalogs",{catalog_version:"restore",schema_version:3,catalog_revision:"test",source_commit:"a",source_url:"test",content_hash:"hash",content_json:"{}",pulse_count:0,full_count:1,created_at:date});
  await restore("runs",{id:"restore",profile:"full",catalog_version:"restore",report_date:date,requested_depth:100,trigger_source:"test",idempotency_key:"restore",status:"complete",query_count:1,created_at:date,updated_at:date});
  const content="verified 🌍";
  const artifact={id:"restore-json",content:"",content_storage:"chunked" as const,content_hash:await sha256Hex(content)};
  await restore("report_artifacts",{...artifact,run_id:"restore",artifact_type:"json",filename:"restore.json",content_type:"application/json",created_at:date});
  await restore("report_artifact_chunks",{artifact_id:artifact.id,chunk_index:0,content});
  expect(await loadReportArtifactContent(env,artifact)).toBe(content);
  expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  expect(await env.DB.prepare("SELECT review_priority_score FROM competitor_registry WHERE package_name='restore_me'").first()).toEqual({review_priority_score:75.3});
});
