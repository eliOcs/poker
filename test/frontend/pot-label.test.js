import { expect } from "@open-wc/testing";
import { potLabel } from "../../src/frontend/pot-label.js";

describe("potLabel", () => {
  it("names no pot when the hand contested only one", () => {
    expect(potLabel(0, 1)).to.equal("");
  });

  it("names the main pot and the side pot", () => {
    expect([potLabel(0, 2), potLabel(1, 2)]).to.deep.equal([
      "Main pot",
      "Side pot",
    ]);
  });

  it("numbers the side pots once there are several", () => {
    expect([potLabel(0, 3), potLabel(1, 3), potLabel(2, 3)]).to.deep.equal([
      "Main pot",
      "Side pot 1",
      "Side pot 2",
    ]);
  });
});
