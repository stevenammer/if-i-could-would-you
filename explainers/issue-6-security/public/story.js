/* Page numbers are the book's printed references. Leave choice IDs stable so
   the ending can tell the reader which decisions led to each consequence. */
window.adventure = {
  start: "opening",
  pages: {
    opening: {
      number: "01",
      title: "I think I made an app",
      paragraphs: [
        "You ask an AI to build you one place to put your job links. You’re pretty sure you applied to the same company twice last week. In your defense, they gave the same job two different names.",
        "Twenty minutes later, you paste a listing into a box and it shows up on a board. You add another one just to see if it was a fluke. It wasn’t.",
        "Now you want it to pull the pay and location out of a listing. The app needs an API key, basically a password it uses when it asks the AI service to do work on your account. You’ve got the key on one tab and the coding chat on the other."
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
        "You ask the assistant to show you where the key goes. It uses a fake key in tests. You type the real one yourself into a private server setting. The code your browser gets never needs a copy.",
        "The next listing comes back with a city and a salary range. Okay. This is kind of ridiculous."
      ],
      choices: [{ id: "continue-local", label: "Import the jobs I already saved", to: "spend" }]
    },
    chatSetup: {
      number: "22",
      title: "That was easy",
      paragraphs: [
        "You paste the key and the assistant says it’s connected. The next listing comes back with a city and a salary range. Okay. This is kind of ridiculous.",
        "The app hides the key when it writes its own activity log. The chat still saves what you typed, key and all. Right now you’re looking at the board."
      ],
      choices: [{ id: "continue-chat", label: "Import the jobs I already saved", to: "spend" }]
    },
    spend: {
      number: "13",
      title: "Can you do all 87?",
      paragraphs: [
        "You find 87 listings you saved over the last few months. You could let the app pull the pay and location from every one while you do the dishes. You already set an email alert for when the bill hits five bucks.",
        "The assistant says if a request fails, it’ll try again. You realize it never said how many times."
      ],
      choices: [
        { id: "cap-import", label: "Start with five jobs and set a stop", to: "budgeted" },
        { id: "alert-only", label: "Import everything. Watch for the email.", to: "uncapped" }
      ]
    },
    budgeted: {
      number: "46",
      title: "Five jobs is plenty",
      paragraphs: [
        "You set a spending limit that can stop requests on the test project and tell the importer to stop after ten tries, including retries. You try five jobs. One comes back empty twice. The other four give you plenty to work with."
      ],
      choices: [{ id: "continue-capped", label: "Take a minute on Twitter", to: "twitter" }]
    },
    uncapped: {
      number: "05",
      title: "Let it cook",
      paragraphs: [
        "You start the import and put a dish in the sink. A few titles pop onto the board. The counter says it’s still working. You leave it alone, which is exactly what you wanted to be able to do."
      ],
      choices: [{ id: "continue-uncapped", label: "Take a minute on Twitter", to: "twitter" }]
    },
    twitter: {
      number: "09",
      title: "Somebody already built this",
      paragraphs: [
        "You open Twitter for a second. Someone’s showing off a job tracker with all its code up on GitHub. The project, or repo, finds duplicate listings and reminds you when it’s time to follow up. It’s got 8,400 stars. Apparently a lot of people wanted to save it. Of course they did. You spent twenty minutes building the part everybody gives away for free.",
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
        "You give it a copy with no keys and permission to read that folder. No editing or running anything yet. The assistant describes the duplicate check and points out that setup would also change your app’s sharing settings. You ask it to build just the duplicate check in a test copy. You look at exactly which lines it changed before keeping them."
      ],
      choices: [{ id: "continue-review", label: "Look at the demo", to: "demo" }]
    },
    repoSetup: {
      number: "17",
      title: "Look, it found a duplicate",
      paragraphs: [
        "You give the assistant permission to edit the project and run setup. A little box asks you to approve the setup changes together. You approve them. The first thing you see on the board is a duplicate warning, which is exactly what you wanted."
      ],
      choices: [{ id: "continue-setup", label: "Look at the demo", to: "demo" }]
    },
    demo: {
      number: "12",
      title: "Let me see it run",
      paragraphs: [
        "The Twitter thread has a separate download somebody posted so you can see the whole thing working. You could open it right here and be done in a minute. You could also put it in a clean virtual computer first.",
        "VirtualBox still has the empty computer you set up to try things. It runs inside this one, with its own files and settings. You’d have to start it and type in fake jobs. It’s getting late."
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
        "You check the virtual computer’s settings before opening the download. The demo can run offline, so you switch off its network. Your folders, clipboard, and devices aren’t shared. You use fake listings and stay signed out. The demo shows a timeline you can sketch from memory. You throw the test computer away. The sketch is all you bring back."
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
      choices: [{ id: "continue-mock", label: "Clean up the board", to: "cleanup" }]
    },
    realInbox: {
      number: "29",
      title: "Real mail. Real fast.",
      paragraphs: [
        "The app pulls in a recruiter reply you missed yesterday. You didn’t even have to remember which inbox it was in. There are only a couple of active threads anyway. You leave automatic replies on so the next one doesn’t sit there overnight."
      ],
      choices: [{ id: "continue-inbox", label: "Clean up the board", to: "cleanup" }]
    },
    cleanup: {
      number: "52",
      title: "That’s definitely the same job",
      paragraphs: [
        "Your board has two cards called Customer Success Manager. One has a note about why you wanted the job. You ask the AI how many other duplicates it can find. It comes back with a list of 14 to merge.",
        "It offers to clean the board up for you. You could restore your backup in a separate test board and try the cleanup there. Or let it get on with it. It’s only 14."
      ],
      choices: [
        { id: "test-restore", label: "Restore a copy and try the merge there", to: "recovery" },
        { id: "bulk-cleanup", label: "Merge the 14 on my real board", to: "merged" }
      ]
    },
    recovery: {
      number: "15",
      title: "Same title. Different company.",
      paragraphs: [
        "You restore the backup into a test board and check that the cards and their notes came back. The cleanup still wants to merge the two Customer Success Manager cards. They’re two different jobs. You skip that pair and check the rest."
      ],
      choices: [{ id: "continue-recovery", label: "Get it ready to share", to: "github" }]
    },
    merged: {
      number: "57",
      title: "That looks a lot better",
      paragraphs: [
        "The board looks cleaner immediately. You swear it took you longer to make dinner than it did to make all this. You send a screenshot to a friend."
      ],
      choices: [{ id: "continue-merged", label: "Get it ready to share", to: "github" }]
    },
    github: {
      number: "27",
      title: "Can I show somebody?",
      paragraphs: [
        "Your friend wants to see the code. The AI offers to publish the project to GitHub. You remember deleting the scratch file where you typed out what you actually thought of an interview. You don’t remember when you deleted it."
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
        "You let the assistant prepare a separate copy with sample listings. You look through the files and the history you’re about to share, then publish that copy yourself. Your friend gets the code and the screenshot."
      ],
      choices: [{ id: "continue-clean", label: "Send a live demo", to: "preview" }]
    },
    push: {
      number: "36",
      title: "I have a GitHub link now",
      paragraphs: [
        "You tell the assistant to make the project public. The front page looks clean. It shows the name, the screenshot, and the setup notes. You don’t open the list of older versions. You send the link."
      ],
      choices: [{ id: "continue-push", label: "Send a live demo", to: "preview" }]
    },
    preview: {
      number: "33",
      title: "Wait. It’s on the internet.",
      paragraphs: [
        "Your friend asks if they can try it without installing anything. Your hosting service can put the working version online. That version has a troubleshooting page that shows real application data so you can see why a listing didn’t import.",
        "You could put up a separate demo with made-up jobs and the debugging page turned off. Or share the working version you’ve already got. Your friend says they only need a minute."
      ],
      aside: "I’ve had to check this on my own projects. Starting a tool on my laptop told me where it was running. I still needed to check who could connect to it.",
      choices: [
        { id: "safe-preview", label: "Make a fake-data demo first", to: "ending" },
        { id: "share-dev", label: "Send the link I already have", to: "ending" }
      ]
    },
    safe: {
      number: "54",
      title: "You built the thing",
      paragraphs: [
        "Your friend adds a pretend job to the board, sees the duplicate warning, and texts you a picture of it. It works on their phone, too.",
        "You open your own board and put tomorrow’s follow-up at the top. Both Customer Success Manager cards are still there. Somewhere between the first prompt and that screenshot, you built yourself an app you can actually use.",
        "Your friend asks if it can track apartments, too. You close the laptop before you build another app."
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
      url: "https://socket.dev/blog/malicious-nuget-packages-fake-job-assessments",
      note: "Socket found 13 malicious software packages tied to fake developer assessments."
    },
    {
      title: "Why deleting a file can leave it in Git history",
      url: "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository",
      note: "GitHub documents how sensitive files can persist in history and what to do if a key is exposed."
    },
    {
      title: "What a spending alert does",
      url: "https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform",
      note: "An alert tells you what was spent. An enforced limit can stop requests, though provider-side enforcement can lag."
    },
    {
      title: "How to know a backup works",
      url: "https://www.cisa.gov/stopransomware/ransomware-guide",
      note: "CISA advises keeping backups and regularly verifying that you can restore from them."
    }
  ],
  diary: [
    { title: "Who could read it?", text: "That’s confidentiality. Think about the API key, the interview note, and the data on the preview page." },
    { title: "Who could change it?", text: "That’s integrity. Think about the setup changes, the emails that went out, and which job cards got merged." },
    { title: "Could you still get to it?", text: "That’s availability. Think about whether you could bring a missing job card back and get to the follow-up you needed." }
  ],
  ownExamples: [
    "A review of my saved drafts found old notes with access information in them. An inbox can be full of stuff that has nothing to do with the job you’re asking an assistant to help with.",
    "I’ve gone back and forth on how to protect my API keys. My filter was supposed to keep sensitive information out of saved logs. Testing found cases it missed. That still leaves me with the question of where a key can go in the first place.",
    "A review found tools on my laptop listening for connections beyond the laptop itself. That gave me two things to check. Who could actually reach them, and what could they do if they got there?"
  ],
  ending(history) {
    const risks = ["paste-key", "alert-only", "follow-repo", "run-on-laptop", "grant-inbox", "bulk-cleanup", "publish-history", "share-dev"];
    return risks.some(id => history.includes(id)) ? "consequence" : "safe";
  },
  debrief(history) {
    const paragraphs = ["You got the tracker working. Keep that part. Here’s what else came with the choices you made."];
    if (history.includes("paste-key")) {
      paragraphs.push("The chat transcript still holds the key. You don’t see any requests you can’t account for. You still revoke it so that copy can’t be used and set a replacement privately.");
    }
    if (history.includes("alert-only")) {
      paragraphs.push("The five-dollar email came through while you were asleep. The importer kept retrying after that. You pause it and open the bill. An alert told you where you were. It never stopped the work.");
    }
    if (history.includes("follow-repo")) {
      paragraphs.push("The setup changed a sharing setting tucked into the batch you approved. The repo text told the assistant what to change and your one approval let it do so. You can have an AI read a repo with no power to change your app. Give it only the changes you pick.");
    }
    if (history.includes("run-on-laptop")) {
      paragraphs.push("A security alert on your regular laptop points back to the demo you opened. The timeline worked. The download also ran unwanted software. You stop using that laptop for the application while you get it checked.");
    }
    if (history.includes("grant-inbox")) {
      paragraphs.push("There’s a message in Sent that you didn’t write. Your app followed someone else’s instructions from an email, pulled up an old note, and sent it. That’s prompt injection. It needed three things to do that: the note, the incoming message, and the ability to send. A version that can only draft a reply leaves the final send with you.");
    }
    if (history.includes("bulk-cleanup")) {
      paragraphs.push("At follow-up time, there’s one Customer Success Manager card where there used to be two. Your interview note was on the one the merge dropped. Without a checked backup, you’re piecing the note together from your email.");
    }
    if (history.includes("publish-history")) {
      paragraphs.push("Your friend texts, “Is this what you really thought of the interview?” Your AI published the existing history. The file was gone from the folder you could see. An older version still had it, and taking it down now can’t recall every copy someone might have made.");
    }
    if (history.includes("share-dev")) {
      paragraphs.push("The link opened the development version, including its debugging page. A visitor could see real application data without signing in. The demo only needed sample jobs.");
    }
    paragraphs.push("On another run, build the same app. See how much of it you can keep while giving it less access.");
    return paragraphs;
  }
};
