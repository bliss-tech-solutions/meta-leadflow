import { describe, expect, it } from "vitest";
import { cleanMetaId, cleanMetaPhone, metaIdVariants } from "../src/utils/metaId";

describe("cleanMetaId", () => {
  it("strips Meta CSV export prefixes", () => {
    expect(cleanMetaId("f:1089981983542272")).toBe("1089981983542272");
    expect(cleanMetaId("l:2076218833083534")).toBe("2076218833083534");
    expect(cleanMetaId("ag:120252242318120506")).toBe("120252242318120506");
    expect(cleanMetaId("as:120252242318130506")).toBe("120252242318130506");
    expect(cleanMetaId("c:120252242318110506")).toBe("120252242318110506");
    expect(cleanMetaId("pg:123456")).toBe("123456");
  });

  it("handles spacing, case, word prefixes, quotes and repeats", () => {
    expect(cleanMetaId("  F : 1089981983542272 ")).toBe("1089981983542272");
    expect(cleanMetaId("form:1089981983542272")).toBe("1089981983542272");
    expect(cleanMetaId("form_id=1089981983542272")).toBe("form_id=1089981983542272");
    expect(cleanMetaId('"f:1089981983542272"')).toBe("1089981983542272");
    expect(cleanMetaId("'1089981983542272")).toBe("1089981983542272");
    expect(cleanMetaId("f:f:1089981983542272")).toBe("1089981983542272");
    expect(cleanMetaId("1089981983542272.0")).toBe("1089981983542272");
  });

  it("keeps bare ids and non-Meta values untouched", () => {
    expect(cleanMetaId("1089981983542272")).toBe("1089981983542272");
    expect(cleanMetaId(1089981983542272)).toBe("1089981983542272");
    expect(cleanMetaId("LEADSYNC_FORM")).toBe("LEADSYNC_FORM");
    expect(cleanMetaId("")).toBe("");
    expect(cleanMetaId(null)).toBe("");
    expect(cleanMetaId(undefined)).toBe("");
  });

  it("cleans Meta phone values", () => {
    expect(cleanMetaPhone("p:+918141643559")).toBe("+918141643559");
    expect(cleanMetaPhone("+918141643559")).toBe("+918141643559");
  });

  it("builds lookup variants for legacy prefixed data", () => {
    expect(metaIdVariants("f:123", "form")).toEqual(["123", "f:123"]);
    expect(metaIdVariants("", "form")).toEqual([]);
  });
});
