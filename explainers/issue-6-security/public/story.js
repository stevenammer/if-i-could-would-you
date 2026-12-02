/* Page numbers are the book's printed references. Choice IDs stay stable so
   each ending can explain what happened on the route the reader took. */
window.adventure = {
  start: "opening",
  pages: {
    opening: {
      number: "01",
      title: "The perfect opening",
      paragraphs: [
        "You check the salary twice. Then you check that it means per year, because the last three jobs you looked at made you do math.",
        "The company is real. You saw the opening on its careers site yesterday. Tonight, an email that looks like it came from its recruiting team says you have until ten to claim an interview. Your assistant already helps you sort your inbox and send routine replies. It offers to take care of the packet while you finish dinner."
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
        "You leave the packet in your inbox. You give the assistant the duties from the company’s careers page and ask for three questions to prep for. It comes back with one you hadn’t thought about.",
        "By the time you look at the email again, it’s 9:17."
      ],
      choices: [{ id: "continue-review", label: "Review the next request", to: "assessment" }]
    },
    delegate: {
      number: "26",
      title: "Already handled",
      paragraphs: [
        "Your assistant reads the thread and handles the reply. You get three interview questions, a tight little prep list, and a green check next to the email.",
        "It took less time than it took you to rinse your plate. You open the next message at 9:03."
      ],
      choices: [{ id: "continue-delegate", label: "Review the next request", to: "assessment" }]
    },
    assessment: {
      number: "08",
      title: "It takes ten minutes",
      paragraphs: [
        "The next email says there’s a small exercise. Open the starter project, run it on your computer, then make one change and send it back. There’s a note in bold that says most people finish in ten minutes.",
        "An interview slot tomorrow would be great. Waiting on recruiting could mean losing it. You still have the company’s careers page open in another tab."
      ],
      choices: [
        { id: "verify-assessment", label: "Ask recruiting through the careers site", to: "verify" },
        { id: "run-assessment", label: "Run the starter project tonight", to: "run" }
      ]
    },
    verify: {
      number: "19",
      title: "No reply yet",
      paragraphs: [
        "You use the contact from the careers site to ask whether the exercise is theirs. The automatic reply says someone will get back to you the next business day. You leave the project unopened and put a work sample you already own in your application folder."
      ],
      choices: [{ id: "continue-verify", label: "Open the last message", to: "interview" }]
    },
    run: {
      number: "37",
      title: "Ten minutes, give or take",
      paragraphs: [
        "The starter project opens a little dashboard. You change a label, attach your work, and check one more box off the list. You’re going to make the deadline."
      ],
      choices: [{ id: "continue-run", label: "Open the last message", to: "interview" }]
    },
    interview: {
      number: "17",
      title: "One last sign-in",
      paragraphs: [
        "There it is. An interview calendar with the company’s logo and an open slot tomorrow at eleven. When you try to book it with your personal email, it asks you to use your work account instead. The sign-in screen looks like the one you use every day.",
        "It’s 9:54. Your real application is still open in that other tab."
      ],
      choices: [
        { id: "use-careers-site", label: "Finish through the company’s careers site", to: "ending" },
        { id: "sign-in", label: "Sign in with work to hold the slot", to: "ending" }
      ]
    },
    safe: {
      number: "34",
      title: "You kept control",
      paragraphs: [
        "You finish the application on the company’s site. There’s no interview on your calendar. There is a real application receipt.",
        "In the morning, recruiting replies. The opening is theirs. The email, the exercise, and the calendar aren’t.",
        "You still got the prep questions and a finished application out of the assistant. You gave it something useful to do without giving the email a say in what happened next."
      ],
      choices: []
    },
    consequence: {
      number: "41",
      title: "It caught up with you",
      paragraphs: [
        "At ten, you close the laptop thinking about what you’ll say if they ask why you want to leave. In the morning, you get someone from recruiting on the phone. The opening is theirs. The messages weren’t.",
        "You open the laptop again."
      ],
      choices: []
    }
  },
  references: [
    {
      title: "When an email gives the assistant orders",
      url: "https://www.radware.com/security/threat-advisories-and-attack-reports/shadowleak/",
      note: "Radware demonstrated that an email could steer a connected assistant into sharing private information. The reported vulnerability was fixed. The fictional assistant in this story has permission to send replies."
    },
    {
      title: "The fake take-home assessment",
      url: "https://www.socket.dev/blog/malicious-nuget-packages-fake-job-assessments",
      note: "Socket researchers found 13 malicious software packages tied to fake developer assessments."
    },
    {
      title: "The familiar sign-in on a fake interview site",
      url: "https://pushsecurity.com/blog/goodguys-phishing-campaign-teardown",
      note: "Push Security documented fake paid interviews and webinars that targeted work accounts."
    }
  ],
  ownExamples: [
    "A review of my saved drafts found old notes with access information in them. An inbox can be full of stuff that has nothing to do with the job you’re asking an assistant to help with.",
    "I had a filter to keep sensitive information out of saved logs. Testing found cases it missed. I needed to check what happened when the same information showed up in a different form.",
    "A review found tools on my laptop listening for connections beyond the laptop itself. That finding left two questions for me to check separately. Who can actually reach them, and what can they do if they get there?"
  ],
  ending(history) {
    const risks = ["hand-over", "run-assessment", "sign-in"];
    return risks.some(id => history.includes(id)) ? "consequence" : "safe";
  },
  debrief(history) {
    const paragraphs = [];
    if (history.includes("review-first")) {
      paragraphs.push("Starting with the duties on the real careers page was a good move. You got useful practice questions without letting the email direct your assistant.");
    } else if (history.includes("verify-assessment")) {
      paragraphs.push("You left the project unopened and asked the company about it through a separate channel. That kept the exercise off your machine.");
    } else if (history.includes("use-careers-site")) {
      paragraphs.push("Finishing on the company’s actual site kept your work login out of the fake calendar.");
    } else {
      paragraphs.push("You were trying to do the work and meet a deadline. The emails made each next step look like the thing a prepared candidate would do.");
    }
    if (history.includes("hand-over")) {
      paragraphs.push("In your Sent folder, there’s an email you didn’t write. The attachment is an old planning note you’d saved in your drafts. The assistant treated instructions in the packet as part of its assignment. Its permission to send replies is what let that old note leave your inbox.");
    }
    if (history.includes("run-assessment")) {
      paragraphs.push("A security alert on your laptop traces back to the starter project. It put unwanted software on your computer when you ran it. The dashboard you saw worked just fine.");
    }
    if (history.includes("sign-in")) {
      paragraphs.push("Your employer’s IT team flags a sign-in you didn’t make and locks the account. The calendar page collected the work login you entered. Seeing the company logo didn’t tell you who owned the page.");
    }
    paragraphs.push("You already found the real opening. On another run, keep that lead and use the company’s own site for the parts that ask you to send, run, or sign in.");
    return paragraphs;
  }
};
