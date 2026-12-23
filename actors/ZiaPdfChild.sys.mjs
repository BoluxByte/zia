// Zia: spots Firefox's PDF viewer and gives it Dia's look (ZiaPdf.sys.mjs,
// zia-pdf.css). Registered by zia.uc.js with a query string that changes
// every session, so Firefox never runs a cached copy of an older version.

export class ZiaPdfChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type !== "DOMContentLoaded") {
      return;
    }
    const doc = this.document;
    const win = this.contentWindow;
    if (!doc || !win) {
      return;
    }
    // Firefox's own viewer: its page runs from resource://pdf.js, which a
    // website's copy of PDF.js can't.
    let isViewer = false;
    try {
      isViewer =
        !!doc.getElementById("outerContainer") &&
        !!doc.getElementById("toolbarViewer") &&
        (doc.nodePrincipal?.spec || "").startsWith("resource://pdf.js");
    } catch (err) {
      isViewer = false;
    }
    if (!isViewer) {
      return;
    }
    try {
      const enabled = Services.cpmm.sharedData.get("zia:pdf-dia-style");
      if (enabled === false) {
        return;
      }
    } catch (err) {
      // no shared setting yet: on by default
    }
    try {
      const url = "chrome://sine/content/zia/actors/ZiaPdf.sys.mjs" + new URL(import.meta.url).search;
      ChromeUtils.importESModule(url).diaPdf(win);
    } catch (err) {
      console.error("[Zia] PDF view:", err);
    }
  }
}
