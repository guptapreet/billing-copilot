import assert from "node:assert/strict";
import { test } from "node:test";
import { factsFor, hasCount, hasFact } from "../evals/facts.js";

test("a count must be a count, not a digit from a date, amount, email or attempt number", () => {
  assert.ok(hasCount("There is **1** subscription past due.", 1));
  assert.ok(hasCount("One customer failed.", 1));
  assert.ok(hasCount("We have 19 active subscriptions.", 19));
  for (const wrong of ["Two customers failed this month (December 1 to December 13, 2026).", "Dev failed on 2026-01-01.", "Dev paid ₹1.00.", "x.1@example.com", "There were 12.", "Dev had 1 failed attempt.", "It is $1,000", "See [refunds#1]."]) {
    assert.equal(hasCount(wrong, 1), false, wrong);
  }
});

test("who and which need every name; how many needs the number or every name", () => {
  const data = { count: 2, customers: [{ name: "Dev Bose" }, { name: "Isha Khan" }] };
  const ok = (question: string, answer: string) => factsFor({ question }, "getFailedPayments", data).some((all) => all.every((f) => hasFact(answer, f)));
  assert.equal(ok("Who failed?", "2 customers failed, including Dev Bose."), false);
  assert.ok(ok("Who failed?", "Dev Bose and Isha Khan."));
  assert.ok(ok("How many failed?", "2 customers."));
  assert.equal(ok("How many failed?", "3 customers."), false);
});
