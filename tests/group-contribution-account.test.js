import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/pages/SavingsDetailsView.jsx", import.meta.url), "utf8");

test("group contribution: account hidden/optional for non-self, required for self", () => {
  assert.match(src, /showAccount = .*kind === "contribution" && selectedMember && !selectedMember\.IsSelf/);
  assert.match(src, /accountRequired = !\(kind === "contribution" && contributionMember && !contributionMember\.IsSelf\)/);
  assert.match(src, /account: contributionMember\?\.IsSelf \? form\.account : ""/);
});
