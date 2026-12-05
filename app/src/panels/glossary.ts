// The Glossary tab: plain definitions of the words and numbers on the screens.
import { GROUPS, TERMS, type Term, searchTerms } from "../data/glossary";

let root: HTMLElement;
let search = "";

/** The sections open now; all start closed. */
const opened = new Set<string>();

function entry(t: Term): HTMLElement {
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
  return box;
}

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
  // one section per group that has entries to show; while searching, every section with a match is open
  list.replaceChildren(
    ...GROUPS.flatMap((g) => {
      const terms = found.filter((t) => t.group === g);
      if (!terms.length) return [];
      const section = document.createElement("details");
      section.className = "gl-section";
      section.dataset.group = g;
      section.open = search.trim() !== "" || opened.has(g);
      const head = document.createElement("summary");
      head.className = "gl-group";
      head.append(g, Object.assign(document.createElement("span"), { className: "gl-count", textContent: ` ${terms.length}` }));
      section.append(head, ...terms.map(entry));
      section.addEventListener("toggle", () => {
        if (search.trim()) return; // opening and closing while searching is not remembered
        if (section.open) opened.add(g);
        else opened.delete(g);
      });
      return [section];
    }),
  );
}

/** Scroll to an entry and mark it for a moment. */
export function showTerm(id: string) {
  if (!TERMS.some((t) => t.id === id)) return;
  search = "";
  root.querySelector<HTMLInputElement>("#gl-search")!.value = "";
  opened.add(TERMS.find((t) => t.id === id)!.group); // its section opens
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
