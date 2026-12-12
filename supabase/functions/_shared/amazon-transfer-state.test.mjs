import test from "node:test";
import assert from "node:assert/strict";
import { canTransition, canStartNewAttempt, TRANSFER } from "./amazon-transfer-state.mjs";

test("cannot mark debited without a source movement", () => {
  assert.deepEqual(canTransition(TRANSFER.STARTED, TRANSFER.DEBITED), {ok:false,reason:"source_movement_required"});
});
test("debit requires a confirmed salida movement", () => {
  assert.equal(canTransition(TRANSFER.STARTED, TRANSFER.DEBITED, {
    sourceMovementId:"m1",sourceMovementType:"entrada"
  }).ok,false);
  assert.equal(canTransition(TRANSFER.STARTED, TRANSFER.DEBITED, {
    sourceMovementId:"m1",sourceMovementType:"salida"
  }).ok,true);
});
test("cannot mark compensated without a compensation movement", () => {
  assert.equal(canTransition(TRANSFER.COMPENSATION_PENDING, TRANSFER.COMPENSATED).reason,
    "compensation_movement_required");
});
test("compensation requires a confirmed entrada", () => {
  assert.equal(canTransition(TRANSFER.COMPENSATION_PENDING, TRANSFER.COMPENSATED, {
    compensationMovementId:"m2",compensationMovementType:"salida"
  }).ok,false);
  assert.equal(canTransition(TRANSFER.COMPENSATION_PENDING, TRANSFER.COMPENSATED, {
    compensationMovementId:"m2",compensationMovementType:"entrada"
  }).ok,true);
});
test("insufficient stock cannot be mislabeled compensated", () => {
  assert.equal(canTransition(TRANSFER.STARTED, TRANSFER.BLOCKED).ok,true);
  assert.equal(canTransition(TRANSFER.STARTED, TRANSFER.COMPENSATED).ok,false);
});
test("blocked attempt waits for stock signal or operator", () => {
  assert.equal(canStartNewAttempt({status:TRANSFER.BLOCKED}).ok,false);
  assert.equal(canStartNewAttempt({status:TRANSFER.BLOCKED,stockChanged:true}).ok,true);
});
test("new attempt is blocked while debit or compensation is unresolved", () => {
  assert.equal(canStartNewAttempt({status:TRANSFER.DEBITED}).ok,false);
  assert.equal(canStartNewAttempt({status:TRANSFER.COMPENSATION_PENDING}).ok,false);
});
test("new attempt is allowed after confirmed compensation", () => {
  assert.equal(canStartNewAttempt({status:TRANSFER.COMPENSATED}).ok,true);
});
test("unknown/manual attempts require explicit resolution", () => {
  assert.equal(canStartNewAttempt({status:TRANSFER.MANUAL}).ok,false);
});
