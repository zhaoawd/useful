import fs from "node:fs";
import path from "node:path";
import { sha256 } from "./ids.js";
import { evidenceDir } from "./paths.js";

/**
 * current_evidence_integrity（8.3 / 9.4）。
 *
 * 每次判定都重新读取产物并校验哈希，**不读取** verification_runs.capture_integrity_status。
 * 后者只是创建时的采集结果，若规则直接读取它，产物被删除或篡改后场景 6 就不成立。
 */
export function recheckEvidence(repoId, run) {
  const detail = { verification_id: run.verification_id, missing_or_mismatched_files: [] };

  if (!run.identity_equal_before_after) {
    detail.identity_equal_before_after = false;
    return { status: "invalid", detail };
  }

  const dir = evidenceDir(repoId, run.verification_id);
  const manifestPath = path.join(dir, "manifest.json");

  let manifestBuf;
  try {
    manifestBuf = fs.readFileSync(manifestPath);
  } catch {
    detail.missing_or_mismatched_files.push({ path: "manifest.json", problem: "missing" });
    return { status: "invalid", detail };
  }
  const manifestSha = sha256(manifestBuf);
  if (manifestSha !== run.evidence_manifest_sha256) {
    detail.missing_or_mismatched_files.push({
      path: "manifest.json",
      problem: "sha256_mismatch",
      expected_sha256: run.evidence_manifest_sha256,
      actual_sha256: manifestSha,
    });
    return { status: "invalid", detail };
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBuf.toString("utf8"));
  } catch {
    detail.missing_or_mismatched_files.push({ path: "manifest.json", problem: "unparsable" });
    return { status: "invalid", detail };
  }

  const expected = [
    { rel: "stdout.log", sha: manifest.evidence?.stdout_sha256 },
    { rel: "stderr.log", sha: manifest.evidence?.stderr_sha256 },
    ...(manifest.evidence?.files ?? []).map((f) => ({
      rel: path.join("artifacts", f.path),
      sha: f.sha256,
    })),
  ];

  for (const { rel, sha } of expected) {
    if (!sha) continue;
    let buf;
    try {
      buf = fs.readFileSync(path.join(dir, rel));
    } catch {
      detail.missing_or_mismatched_files.push({ path: rel, problem: "missing" });
      continue;
    }
    const actual = sha256(buf);
    if (actual !== sha) {
      detail.missing_or_mismatched_files.push({
        path: rel,
        problem: "sha256_mismatch",
        expected_sha256: sha,
        actual_sha256: actual,
      });
    }
  }

  return detail.missing_or_mismatched_files.length
    ? { status: "invalid", detail }
    : { status: "valid", detail };
}
