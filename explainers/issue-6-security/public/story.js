/* Page numbers are the book's printed references. Leave choice IDs stable so
   the ending can tell the reader which decisions led to each consequence. */
window.adventure = {
  start: "opening",
  pages: {
    opening: {
      number: "01",
      title: "I think I made an app",
      paragraphs: [
        "You tell an AI coding assistant what you actually want. One place to put job links so you can remember what you applied for. Is that too much to ask from a computer that somehow knows every video you watched in 2018?",
        "Twenty minutes later, you paste a listing into a box and it shows up on a board. You add another one just to see if it was a fluke. It wasn’t.",
        "Now you want it to pull the pay and location out of each listing. The app needs a key to talk to the AI service. You’ve got the key on one tab and a chat window on the other."
      ],
      packet: "API setup",
      choices: [
        { id: "local-secret", label: "Set the key privately on my computer", to: "localSetup" },
        { id: "paste-key", label: "Paste the key into the coding chat", to: "chatSetup" }
      ]
    },
    localSetup: {
      number: "06",
      title: "It needs the name",
      paragraphs: [
        "You ask where the key goes without sharing it. You set it privately for the part of the app that runs on your computer. The assistant builds the rest using the name of the setting.",
        "The next listing comes back with a city and a salary range. Okay. This is kind of ridiculous."
      ],
      choices: [{ id: "continue-local", label: "Keep building", to: "twitter" }]
    },
    chatSetup: {
      number: "22",
      title: "That was easy",
      paragraphs: [
        "You paste the key and the assistant says it’s connected. The next listing comes back with a city and a salary range. Okay. This is kind of ridiculous.",
        "The message with the key is still in the chat. Right now you’re looking at the board."
      ],
      choices: [{ id: "continue-chat", label: "Keep building", to: "twitter" }]
    },
    twitter: {
      number: "09",
      title: "Somebody already built this",
      paragraphs: [
        "You open Twitter for a second. Someone’s showing off an open-source job-hunt repo. It tracks applications, finds duplicate listings, and reminds you when it’s time to follow up. It’s got 8,400 GitHub stars. Of course it does. You spent twenty minutes building the part everybody gives away for free.",
        "The post says you can point your AI at the repo and have it working tonight. Your AI asks what you want it to do with the link."
      ],
      packet: "Repo link",
      choices: [
        { id: "review-repo", label: "Ask what it does before making changes", to: "repoNotes" },
        { id: "follow-repo", label: "Tell the AI to follow the repo’s setup", to: "repoSetup" }
      ]
    },
    repoNotes: {
      number: "31",
      title: "A weekend’s worth of ideas",
      paragraphs: [
        "You ask for a read-only review. The assistant tells you the duplicate check is the part you want and that the setup would make changes outside your little app. It lists those changes. You ask it to write its own duplicate check using fake listings."
      ],
      choices: [{ id: "continue-review", label: "Look at the demo", to: "demo" }]
    },
    repoSetup: {
      number: "17",
      title: "Look, it found a duplicate",
      paragraphs: [
        "The assistant starts following the setup notes. It says it made the changes it needed. You get a duplicate warning on the board, which is exactly what you wanted. You don’t go back through the rest of the changes."
      ],
      choices: [{ id: "continue-setup", label: "Look at the demo", to: "demo" }]
    },
    demo: {
      number: "12",
      title: "Let me see it run",
      paragraphs: [
        "The Twitter thread has a separate download somebody posted so you can see the whole thing working. You could open it right here and be done in a minute. You could also put it in a clean virtual computer first.",
        "VirtualBox still has the empty machine you set up to try things. You’d have to start it and use fake job listings. You’d also have to wait for it to start. It’s getting late."
      ],
      choices: [
        { id: "isolate-demo", label: "Use the clean VirtualBox machine", to: "isolated" },
        { id: "run-on-laptop", label: "Open it on my everyday laptop", to: "laptop" }
      ]
    },
    isolated: {
      number: "37",
      title: "It worked in the box",
      paragraphs: [
        "You use the separate machine with fake listings. Your main files, logins, and keys stay outside it. The demo shows a little timeline that makes it obvious which application went quiet. That’s the idea you bring back to your app."
      ],
      choices: [{ id: "continue-vm", label: "Add the follow-up feature", to: "inbox" }]
    },
    laptop: {
      number: "24",
      title: "It worked on the laptop",
      paragraphs: [
        "The demo starts right up. There’s a little timeline that makes it obvious which application went quiet. You like it enough to ask your AI to make something like it on your board."
      ],
      choices: [{ id: "continue-laptop", label: "Add the follow-up feature", to: "inbox" }]
    },
    inbox: {
      number: "19",
      title: "Could it just read my email?",
      paragraphs: [
        "The timeline works. Now you want it to notice when a recruiter writes back. Your AI can build a version that reads a few sample replies. Or you can connect your whole inbox, give it permission to send, and try it with real mail right away."
      ],
      aside: "I’ve found old stuff in my own drafts that had no business being part of an AI task. Some of it had been sitting there long enough that I forgot it existed.",
      choices: [
        { id: "draft-only", label: "Use fake replies and keep sending manual", to: "mockInbox" },
        { id: "grant-inbox", label: "Connect my inbox and let it reply", to: "realInbox" }
      ]
    },
    mockInbox: {
      number: "42",
      title: "Three fake emails later",
      paragraphs: [
        "You make up a rejection, an interview invite, and a reply that says absolutely nothing in three paragraphs. The timeline handles all three. The app can draft a follow-up. You’ll decide whether it goes out."
      ],
      choices: [{ id: "continue-mock", label: "Get it ready to share", to: "github" }]
    },
    realInbox: {
      number: "29",
      title: "Real mail. Real fast.",
      paragraphs: [
        "The app pulls in a recruiter reply you missed yesterday. You didn’t even have to remember which inbox it was in. You leave automatic replies on so the next one doesn’t sit there overnight."
      ],
      choices: [{ id: "continue-inbox", label: "Get it ready to share", to: "github" }]
    },
    github: {
      number: "27",
      title: "Can I show somebody?",
      paragraphs: [
        "You send a screenshot to a friend. They ask for the GitHub link. Your project has test files, notes and a few screenshots in it. You deleted a scratch file from the folder earlier, which feels like cleaning up until you remember you already saved it in Git history."
      ],
      choices: [
        { id: "clean-repo", label: "Make a clean copy with fake data", to: "clean" },
        { id: "publish-history", label: "Make the existing repo public", to: "push" }
      ]
    },
    clean: {
      number: "48",
      title: "A version I can hand somebody",
      paragraphs: [
        "You make a fresh copy with sample listings and check the files you’re actually sharing. Your friend can see how it works without seeing the stuff you used to build it."
      ],
      choices: [{ id: "continue-clean", label: "Send a live demo", to: "preview" }]
    },
    push: {
      number: "36",
      title: "I have a GitHub link now",
      paragraphs: [
        "You make the project public. The front page looks clean. It shows the name, the screenshot, and the setup notes. You send the link."
      ],
      choices: [{ id: "continue-push", label: "Send a live demo", to: "preview" }]
    },
    preview: {
      number: "33",
      title: "Wait. It’s on the internet.",
      paragraphs: [
        "Your friend asks if they can try it without installing anything. You’ve got a hosted preview that could do the job. Your development version has a page that shows the data the app is working with so you can see why a listing didn’t import.",
        "You could put up a separate demo with made-up jobs and the debugging page turned off. Or share the working version you’ve already got. Your friend says they only need a minute."
      ],
      aside: "I’ve had to check this on my own projects. Starting a tool on my laptop told me where it was running. I still needed to check who could connect to it.",
      choices: [
        { id: "safe-preview", label: "Share a separate demo with fake jobs", to: "ending" },
        { id: "share-dev", label: "Send the development preview as-is", to: "ending" }
      ]
    },
    safe: {
      number: "54",
      title: "You built the thing",
      paragraphs: [
        "Your friend adds a pretend job to the board, sees the duplicate warning, and texts you a picture of it. It works on their phone, too.",
        "You open your own board and put tomorrow’s follow-up at the top. That was the thing you wanted in the first place. Somewhere between the first prompt and that screenshot, you built yourself an app you can actually use."
      ],
      choices: []
    },
    consequence: {
      number: "61",
      title: "The app still works",
      paragraphs: [
        "Your friend sends the screenshot. The board looks good. You look at it for a second longer than you need to, because you made that.",
        "The next morning, you sit down to add a job and find something else you need to deal with first."
      ],
      choices: []
    }
  },
  references: [
    {
      title: "Keeping an API key out of chat and code",
      url: "https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety",
      note: "OpenAI recommends storing keys securely and keeping them out of source code and client-side apps."
    },
    {
      title: "When untrusted content steers an assistant",
      url: "https://www.radware.com/security/threat-advisories-and-attack-reports/shadowleak/",
      note: "Radware demonstrated the risk through email. The reported vulnerability was fixed. The repo scene is a fictional example of the same trust problem in a different setting."
    },
    {
      title: "When a project download is the trap",
      url: "https://www.socket.dev/blog/malicious-nuget-packages-fake-job-assessments",
      note: "Socket found 13 malicious software packages tied to fake developer assessments."
    },
    {
      title: "Why deleting a file can leave it in Git history",
      url: "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository",
      note: "GitHub documents how sensitive files can persist in history and what to do if a key is exposed."
    }
  ],
  ownExamples: [
    "A review of my saved drafts found old notes with access information in them. An inbox can be full of stuff that has nothing to do with the job you’re asking an assistant to help with.",
    "My filter was supposed to keep sensitive information out of saved logs. Testing found cases it missed. I needed to check what happened when the same information showed up in a different form.",
    "A review found tools on my laptop listening for connections beyond the laptop itself. That gave me two things to check. Who could actually reach them, and what could they do if they got there?"
  ],
  ending(history) {
    const risks = ["paste-key", "follow-repo", "run-on-laptop", "grant-inbox", "publish-history", "share-dev"];
    return risks.some(id => history.includes(id)) ? "consequence" : "safe";
  },
  debrief(history) {
    const paragraphs = ["You got the tracker working. Keep that part. Here’s what else came with the choices you made."];
    if (history.includes("paste-key")) {
      paragraphs.push("The chat transcript still contains a live API key. Treat it as exposed and replace it. Give the app the new key through its private settings.");
    }
    if (history.includes("follow-repo")) {
      paragraphs.push("The assistant changed a project setting you never asked it to touch. It took the repo’s setup text as permission. Next time, read what it wants to change before letting it make the changes.");
    }
    if (history.includes("run-on-laptop")) {
      paragraphs.push("A security alert on your regular laptop points back to the demo you opened. The timeline worked. The download also ran unwanted software. If you need to inspect unfamiliar software, use a separate environment without your real accounts, keys, or shared files.");
    }
    if (history.includes("grant-inbox")) {
      paragraphs.push("There’s a message in Sent that you didn’t write. Your app followed a request in an incoming email and replied with an old note from the account. Giving it both the inbox and the ability to send made that possible in this story.");
    }
    if (history.includes("publish-history")) {
      paragraphs.push("Your friend finds a real application note in an older version of the repo. You removed it from the current folder. Making the existing repo public shared its history too.");
    }
    if (history.includes("share-dev")) {
      paragraphs.push("The link opened the development version, including its debugging page. A visitor could see real application data without signing in. The demo only needed sample jobs.");
    }
    paragraphs.push("On another run, build the same app. See how much of it you can keep while giving it less access.");
    return paragraphs;
  }
};
