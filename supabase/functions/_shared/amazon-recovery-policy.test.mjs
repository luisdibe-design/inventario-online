import test from "node:test";
import assert from "node:assert/strict";
import { classifyRecoveryResult, nextTechnicalRetryAt, RETRY } from "./amazon-recovery-policy.mjs";

test("confirmed deduction is success", () => {
  assert.equal(classifyRecoveryResult({httpStatus:200, body:{inventory_result:{action:"deducted"}, needs_review:false}}).kind, RETRY.SUCCESS);
});
test("already recorded is idempotent success", () => {
  assert.equal(classifyRecoveryResult({httpStatus:200, body:{inventory_result:{action:"already_recorded"}}}).kind, RETRY.SUCCESS);
});
test("insufficient inventory is business-blocked, not a technical retry", () => {
  assert.equal(classifyRecoveryResult({httpStatus:200, body:{inventory_result:{action:"insufficient_stock"}, needs_review:true}}).kind, RETRY.BUSINESS_BLOCKED);
});
test("manual review is business-blocked", () => {
  assert.equal(classifyRecoveryResult({httpStatus:200, body:{inventory_result:{action:"manual_review"}, needs_review:true}}).kind, RETRY.BUSINESS_BLOCKED);
});
test("429 is a technical retry", () => {
  assert.equal(classifyRecoveryResult({httpStatus:429, body:{retryable:true}}).kind, RETRY.TECHNICAL_RETRY);
});
test("5xx is a technical retry", () => {
  assert.equal(classifyRecoveryResult({httpStatus:503, body:{}}).kind, RETRY.TECHNICAL_RETRY);
});
test("unrecognized HTTP 200 is never success", () => {
  assert.equal(classifyRecoveryResult({httpStatus:200, body:{inventory_result:{action:"pending"}}}).kind, RETRY.UNKNOWN);
});
test("manual-review transfer prevents success classification", () => {
  assert.equal(classifyRecoveryResult({httpStatus:200, body:{
    inventory_result:{action:"deducted"}, interbase_results:[{action:"manual_review"}]
  }}).kind, RETRY.BUSINESS_BLOCKED);
});
test("technical backoff starts at 15 minutes", () => {
  assert.equal(nextTechnicalRetryAt({now:0,attemptCount:0}), "1970-01-01T00:15:00.000Z");
});
test("technical backoff doubles and caps at six hours", () => {
  assert.equal(nextTechnicalRetryAt({now:0,attemptCount:1}), "1970-01-01T00:30:00.000Z");
  assert.equal(nextTechnicalRetryAt({now:0,attemptCount:20}), "1970-01-01T06:00:00.000Z");
});
