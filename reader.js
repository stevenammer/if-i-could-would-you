(() => {
  const { start, pages, ending, debrief, diary, references, ownExamples } = window.adventure;
  const binding = document.querySelector("#binding");
  const title = document.querySelector("#page-title");
  const number = document.querySelector("#page-number");
  const progress = document.querySelector("#decision-progress");
  const passage = document.querySelector("#passage");
  const choices = document.querySelector("#choices");
  const diaryPanel = document.querySelector("#diary");
  const diaryList = document.querySelector("#diary-list");
  const referencePanel = document.querySelector("#references");
  const sourceList = document.querySelector("#source-list");
  const examplePanel = document.querySelector("#own-examples");
  const exampleList = document.querySelector("#example-list");
  const packetArea = document.querySelector("#packet-area");
  const packet = document.querySelector("#packet");
  const packetLabel = document.querySelector("#packet-label");
  const startOver = document.querySelector("#start-over");
  const turnEffect = document.querySelector("#paper-turn");
  const leaves = Array.from(turnEffect.children);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const decisionPages = Object.values(pages).filter(page => page.choices.length > 1);
  const decisionIds = new Set(decisionPages.flatMap(page => page.choices.map(choice => choice.id)));

  let current = start;
  let history = [];
  let turning = false;
  let pointerDrag = null;

  function clearDropTargets() {
    choices.querySelectorAll(".drop-ready").forEach(button => button.classList.remove("drop-ready"));
  }

  function choiceAt(x, y) {
    return document.elementFromPoint(x, y)?.closest(".choice[data-choice]") ?? null;
  }

  function render(focus = true) {
    const page = pages[current];
    number.textContent = page.number;
    progress.hidden = page.choices.length <= 1;
    if (!progress.hidden) {
      const step = history.filter(id => decisionIds.has(id)).length + 1;
      progress.textContent = `Choice ${step} of ${decisionPages.length}`;
    }
    title.textContent = page.title;
    packetArea.hidden = !page.packet;
    if (page.packet) {
      packetLabel.textContent = page.packet;
      packet.setAttribute("aria-label", page.packet);
    }
    for (const panel of [diaryPanel, referencePanel, examplePanel]) {
      panel.hidden = Boolean(page.choices.length);
      panel.open = false;
    }
    startOver.hidden = current === start || !page.choices.length;
    startOver.disabled = binding.classList.contains("turning");
    const paragraphs = current === "consequence" ? page.paragraphs.concat(debrief(history)) : page.paragraphs;
    passage.replaceChildren(...paragraphs.map(text => {
      const paragraph = document.createElement("p");
      paragraph.textContent = text;
      return paragraph;
    }));
    if (page.aside) {
      const aside = document.createElement("p");
      aside.className = "author-aside";
      aside.textContent = page.aside;
      passage.append(aside);
    }

    choices.replaceChildren();
    for (const choice of page.choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "choice";
      button.disabled = startOver.disabled;
      button.dataset.choice = choice.id;
      const label = document.createElement("span");
      label.textContent = choice.label;
      button.append(label);
      if (choice.to !== "ending") {
        const folio = document.createElement("span");
        folio.className = "choice-folio";
        folio.setAttribute("aria-hidden", "true");
        folio.textContent = pages[choice.to].number;
        button.append(folio);
      }
      button.addEventListener("click", () => follow(choice.id));
      choices.append(button);
    }
    if (!page.choices.length) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "choice retry";
      retry.disabled = startOver.disabled;
      retry.textContent = "Try again";
      retry.addEventListener("click", restart);
      choices.append(retry);
    }
    if (focus) {
      title.focus({ preventScroll: true });
      if (title.getBoundingClientRect().top < 12 || title.getBoundingClientRect().bottom > innerHeight) {
        title.scrollIntoView({ block: "start" });
      }
    }
  }

  async function turnTo(next) {
    if (turning) return;
    turning = true;
    const direction = Number(pages[next].number) < Number(pages[current].number) ? -1 : 1;
    current = next;
    try {
      if (!reducedMotion.matches && typeof leaves[0].animate === "function") {
        binding.classList.add("turning");
        const flips = leaves.map((leaf, index) => {
          leaf.style.transformOrigin = direction === 1 ? "left center" : "right center";
          return leaf.animate([
            { opacity: 1, transform: "rotateY(0deg) skewY(0deg)" },
            { opacity: 1, transform: `rotateY(${-50 * direction}deg) skewY(${-4 * direction}deg)`, offset: 0.31 },
            { opacity: 0.94, transform: `rotateY(${-106 * direction}deg) skewY(${4 * direction}deg)`, offset: 0.67 },
            { opacity: 0, transform: `rotateY(${-169 * direction}deg) skewY(0deg)` }
          ], { duration: 310, delay: index * 48, easing: "cubic-bezier(.36,.04,.27,1)" });
        });
        render();
        await Promise.allSettled(flips.map(animation => animation.finished));
      } else {
        render();
      }
    } finally {
      binding.classList.remove("turning");
      turning = false;
      startOver.disabled = false;
      choices.querySelectorAll("button:disabled").forEach(button => { button.disabled = false; });
    }
  }

  function follow(choiceId) {
    if (turning) return;
    const choice = pages[current].choices.find(option => option.id === choiceId);
    if (!choice) return;
    history.push(choice.id);
    turnTo(choice.to === "ending" ? ending(history) : choice.to);
  }

  function restart() {
    if (turning) return;
    history = [];
    turnTo(start);
  }

  // Capture the pointer so mouse, pen, and touch all follow the same drop path.
  packet.addEventListener("pointerdown", event => {
    if (event.button !== 0 || turning || pointerDrag) return;
    event.preventDefault();
    packet.setPointerCapture(event.pointerId);
    pointerDrag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  packet.addEventListener("pointermove", event => {
    if (pointerDrag?.id !== event.pointerId) return;
    const x = event.clientX - pointerDrag.x;
    const y = event.clientY - pointerDrag.y;
    packet.style.transform = `translate(${x}px, ${y}px)`;
    packet.classList.add("dragging");
    clearDropTargets();
    choiceAt(event.clientX, event.clientY)?.classList.add("drop-ready");
  });
  function endPointer(event) {
    if (pointerDrag?.id !== event.pointerId) return;
    const target = event.type === "pointerup" ? choiceAt(event.clientX, event.clientY) : null;
    pointerDrag = null;
    packet.classList.remove("dragging");
    packet.style.transform = "";
    clearDropTargets();
    if (target) follow(target.dataset.choice);
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    packet.addEventListener(type, endPointer);
  }
  startOver.addEventListener("click", restart);
  diaryList.replaceChildren(...diary.flatMap(item => {
    const term = document.createElement("dt");
    term.textContent = item.title;
    const description = document.createElement("dd");
    description.textContent = item.text;
    return [term, description];
  }));
  sourceList.replaceChildren(...references.map(source => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = source.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = source.title;
    const note = document.createElement("p");
    note.textContent = source.note;
    item.append(link, note);
    return item;
  }));
  exampleList.replaceChildren(...ownExamples.map(example => {
    const paragraph = document.createElement("p");
    paragraph.textContent = example;
    return paragraph;
  }));
  render(false);
})();
