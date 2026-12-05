// The Glossary tab: plain definitions of the words and numbers on the screens.
import { TERMS, searchTerms } from "../data/glossary";

let root: HTMLElement;
let search = "";

function paint() {
  const list = root.querySelector<HTMLElement>("#gl-list")!;
  const found = searchTerms(search);
  if (!found.length) {
    const none = document.createElement("p");
    none.className = "empty";
    none.textContent = "Nothing in the glossary matches that.";
    list.replaceChildren(none);
    return;
  }
  list.replaceChildren(
    ...found.flatMap((t, i) => {
      const box = document.createElement("section");
      box.className = "gl-term";
      box.id = `gl-${t.id}`;
      box.tabIndex = -1;
      const name = document.createElement("h2");
      name.textContent = t.name;
      box.append(name);
      for (const para of t.text) {
        const p = document.createElement("p");
        p.textContent = para;
        box.append(p);
      }
      // a heading where a group of entries starts (the skills sit together under "Skills")
      if (!t.group || found[i - 1]?.group === t.group) return [box];
      const head = document.createElement("h2");
      head.className = "gl-group";
      head.textContent = t.group;
      return [head, box];
    }),
  );
}

/** Scroll to an entry and mark it for a moment. */
export function showTerm(id: string) {
  if (!TERMS.some((t) => t.id === id)) return;
  search = "";
  root.querySelector<HTMLInputElement>("#gl-search")!.value = "";
  paint();
  const box = root.querySelector<HTMLElement>(`#gl-${id}`);
  if (!box) return;
  box.scrollIntoView({ block: "start" });
  box.focus({ preventScroll: true });
  box.classList.add("found");
  setTimeout(() => box.classList.remove("found"), 2500);
}

export function initGlossary(panel: HTMLElement) {
  root = panel;
  const head = document.createElement("div");
  head.className = "sb-head";
  const h = document.createElement("h1");
  h.textContent = "Glossary";
  const box = document.createElement("input");
  box.type = "search";
  box.id = "gl-search";
  box.placeholder = "Search the glossary";
  box.setAttribute("aria-label", "Search the glossary");
  box.addEventListener("input", () => {
    search = box.value;
    paint();
  });
  head.append(h, box);
  const intro = document.createElement("p");
  intro.className = "hint";
  intro.textContent = "What the words and numbers in the app mean. Underlined words on the other screens open their entry here.";
  const list = document.createElement("div");
  list.id = "gl-list";
  root.replaceChildren(head, intro, list);
  paint();
}
