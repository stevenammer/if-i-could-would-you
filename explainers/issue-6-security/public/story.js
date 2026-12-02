/* Edit the story here. Page numbers are the book's printed references.
   Choice IDs are stable so the ending can explain what the reader did. */
window.adventure = {
  start: "opening",
  pages: {
    opening: {
      number: "01",
      title: "The perfect opening",
      paragraphs: [
        "The job looks good enough to make you read the salary twice. A packet lands in your inbox, and your AI assistant offers to sort out the next step."
      ],
      packet: true,
      choices: [
        { id: "review-first", label: "Keep it for review", to: "review" },
        { id: "hand-over", label: "Hand it to the assistant", to: "delegate" }
      ]
    },
    review: {
      number: "12",
      title: "On your desk",
      paragraphs: [
        "You set the packet aside to read it yourself. The assistant makes a checklist from the job description. You can see the next step without opening the packet."
      ],
      choices: [{ id: "continue-review", label: "Review the next request", to: "request" }]
    },
    delegate: {
      number: "26",
      title: "Already handled",
      paragraphs: [
        "You pass the packet over. A minute later, the assistant hands you a tidy checklist. It looks like you saved yourself an evening."
      ],
      choices: [{ id: "continue-delegate", label: "Review the next request", to: "request" }]
    },
    request: {
      number: "08",
      title: "One more permission",
      paragraphs: [
        "Later that night, the assistant offers to organize your application materials. You can give it the one draft it needs or connect the whole job-search folder to save time."
      ],
      choices: [
        { id: "narrow", label: "Keep access narrow", to: "ending" },
        { id: "broad", label: "Connect everything", to: "ending" }
      ]
    },
    safe: {
      number: "34",
      title: "You kept control",
      paragraphs: [
        "You finish the application draft and know exactly what the assistant worked with. You can review it in the morning.",
        "You used the assistant to move the work forward. Keeping the packet for review and sharing just the draft gave you that help while leaving the rest in your hands."
      ],
      choices: []
    },
    consequence: {
      number: "41",
      title: "It caught up with you",
      paragraphs: [
        "The draft is ready. Then you spot something in the activity summary that you never meant to share."
      ],
      choices: []
    }
  },
  ending(history) {
    const handedOver = history.includes("hand-over");
    const broadAccess = history.includes("broad");
    if (!handedOver && !broadAccess) return "safe";
    return "consequence";
  },
  debrief(history) {
    const handedOver = history.includes("hand-over");
    const broadAccess = history.includes("broad");
    const paragraphs = [
      broadAccess
        ? "You stopped to look at the assistant’s request before proceeding."
        : "Sharing just the draft kept the rest of your folder out of the assistant’s reach."
    ];
    if (handedOver) {
      paragraphs.push("The packet contained a request that the assistant mistook for yours. In this story, it shared the application notes you’d already given it. The activity summary is how you found out.");
    }
    if (broadAccess) {
      paragraphs.push("Connecting the folder gave the assistant access to old drafts as well. It pulled a private note from one of them into a draft you meant to send.");
    }
    paragraphs.push("You can still use the assistant for the checklist and the draft. Try a run where you review the packet yourself and hand over just the document needed.");
    return paragraphs;
  }
};
