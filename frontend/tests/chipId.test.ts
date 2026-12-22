import { describe, expect, it } from "vitest";
import { shortChipId } from "../src/utils/chipId";

describe("shortChipId", () => {
  it("keeps the device-specific bytes, not only the shared vendor prefix", () => {
    // MACs 10:20:30:AA:BB:CC and 10:20:30:AA:BB:DD: same vendor, same fourth byte.
    expect(shortChipId("0000CCBBAA302010")).toBe("CCBBAA30");
    expect(shortChipId("0000DDBBAA302010")).toBe("DDBBAA30");
  });
});
