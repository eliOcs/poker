import { fixture, expect, html } from "@open-wc/testing";
import "../../src/frontend/help.js";
import { HELP_ARTICLES } from "../../src/shared/help-articles.js";

describe("phg-help", () => {
  it("lists every article on its front page", async () => {
    const element = await fixture(html`<phg-help></phg-help>`);
    const links = [...element.querySelectorAll(".help-articles a")].map(
      (link) => link.getAttribute("href"),
    );

    expect(links).to.deep.equal(
      HELP_ARTICLES.map(({ slug }) => `/help/${slug}`),
    );
  });

  it("shows each article under its title", async () => {
    for (const article of HELP_ARTICLES) {
      const element = await fixture(
        html`<phg-help .article=${article}></phg-help>`,
      );

      expect(element.querySelector("h1").textContent).to.equal(article.title);
      expect(element.querySelectorAll("h2").length).to.be.greaterThan(0);
    }
  });
});
