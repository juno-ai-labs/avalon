import { describe, it } from "vitest";
import { storeGuarantees } from "../src/store/suite";
import { testStore } from "./helpers/rally";

describe("the Postgres store keeps the store guarantees (acceptance 13)", () => {
  const store = testStore();
  for (const guarantee of storeGuarantees(() => store)) it(guarantee.name, guarantee.check);
});
