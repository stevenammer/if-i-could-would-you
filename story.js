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
        "Then you find three listings that close at midnight. You want the app to pull out the pay and location so you know which one to start with. It needs an API key, basically a password it uses to ask the AI service to do work on your account.",
        "You can set the key yourself if you can find the server settings. The assistant can get the first search working now if you give it a temporary key from a separate project. You’ll have to remember to revoke that key when you’re done."
      ],
      illustration: { src: "art/job-tracker.webp", alt: "A job tracker taking shape on a laptop" },
      packet: "API setup",
      choices: [
        { id: "local-secret", label: "Find the server settings and enter the key myself", to: "localSetup" },
        { id: "paste-key", label: "Use a temporary project key and test the listings now", to: "chatSetup" }
      ]
    },
    localSetup: {
      number: "06",
      title: "It needs the name",
      paragraphs: [
        "You ask the assistant to show you where the key goes. It uses a fake key in tests. You spend a few minutes finding the right server setting, then type the real one there yourself. The code your browser gets never needs a copy.",
        "The next listing comes back with a city and a salary range. Okay. This is kind of ridiculous."
      ],
      choices: [{ id: "continue-local", label: "Import the jobs I already saved", to: "spend" }]
    },
    chatSetup: {
      number: "22",
      title: "That was easy",
      paragraphs: [
        "You paste the temporary key into chat and the assistant gets the search working. The next listing comes back with a city and a salary range. Okay. This is kind of ridiculous.",
        "The key is limited to that project. The app hides it in its activity log, but the chat keeps what you typed. You put a sticky note on the laptop to revoke it later."
      ],
      choices: [{ id: "continue-chat", label: "Import the jobs I already saved", to: "spend" }]
    },
    spend: {
      number: "13",
      title: "Can you do all 87?",
      paragraphs: [
        "You find 87 listings you saved over the last few months. Some hide the salary near the bottom. You want that list sorted before your lunch break tomorrow.",
        "The estimate for all 87 is under five bucks, and you’ve set a five-dollar alert. The estimate assumes each listing works on the first try. You can get five done tonight and check the retry behavior, or do the dishes while the whole list runs."
      ],
      choices: [
        { id: "cap-import", label: "Start with five jobs and set a stop", to: "budgeted" },
        { id: "alert-only", label: "Run all 87 now with the billing alert on", to: "uncapped" }
      ]
    },
    budgeted: {
      number: "46",
      title: "Five jobs is plenty",
      paragraphs: [
        "You set a spending limit that can stop requests on the test project and tell the importer to stop after ten tries, including retries. You try five jobs. One comes back empty twice. The other four give you plenty to work with. The remaining 82 will have to wait."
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
        "The post says you can point your AI at the repo and have it working tonight. Your AI asks what you want it to do with the link. Reading first gives you a chance to choose changes, but you’ll have to assemble the feature yourself. Following setup could get the whole thing working tonight and lets that project make changes you haven’t inspected individually."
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
        "You give it a copy with no keys and permission to read that folder. No editing or running anything yet. The assistant describes the duplicate check and points out that setup would also change your app’s sharing settings. You ask it to build just the duplicate check in a test copy. You look at exactly which lines it changed before keeping them. The reminder feature will take another evening."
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
        "The project maintainer has posted a signed demo. The signature checks out. You still have to decide where to try it.",
        "The empty virtual computer you set up last month can show you the timeline with fake jobs. Your regular laptop can test the one thing you actually care about: whether the timeline works with the old spreadsheet you’ve been keeping for three years. It’s getting late."
      ],
      choices: [
        { id: "isolate-demo", label: "Try the timeline with sample jobs in the spare virtual machine", to: "isolated" },
        { id: "run-on-laptop", label: "Check whether the signed demo handles my old spreadsheet", to: "laptop" }
      ]
    },
    isolated: {
      number: "37",
      title: "It worked in the box",
      paragraphs: [
        "You check the virtual computer’s settings before opening the download. The demo can run offline, so you switch off its network. Your folders, clipboard, and devices aren’t shared. You use fake listings and stay signed out. The demo shows a timeline you can sketch from memory. You throw the test computer away. The sketch is all you bring back. You can’t tell yet how the timeline will handle your actual jobs."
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
        "A recruiter said they’d send interview slots tonight. Last time you saw a message like that after dinner, the slot you wanted was already taken. Your assistant could hold a time for you by email, and you can set it to stop in the morning.",
        "You can test with sample replies and keep checking the real inbox yourself. Or let it cover the evening. The connection it needs to send a reply can also see older mail."
      ],
      illustration: { src: "art/inbox.webp", alt: "A phone notification on the kitchen counter" },
      aside: "I’ve found old stuff in my own drafts that had no business being part of an AI task. Some of it had been sitting there long enough that I forgot it existed.",
      choices: [
        { id: "draft-only", label: "Use fake replies and keep sending manual", to: "mockInbox" },
        { id: "grant-inbox", label: "Let it cover the inbox until morning", to: "realInbox" }
      ]
    },
    mockInbox: {
      number: "42",
      title: "Three fake emails later",
      paragraphs: [
        "You make up a rejection, an interview invite, and a reply that says absolutely nothing in three paragraphs. The timeline handles all three. The app can draft a follow-up. You’ll decide whether it goes out, and you still need to check for new messages yourself."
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
        "It offers to clean the board up for you. You could restore your backup in a separate test board and try the cleanup there. That takes time and you might still miss a bad match. Or let it get on with all 14 now, knowing a mistaken merge could take a note with it."
      ],
      illustration: { src: "art/job-cards.webp", alt: "Job cards waiting to be sorted" },
      choices: [
        { id: "test-restore", label: "Restore a copy and try the merge there", to: "recovery" },
        { id: "bulk-cleanup", label: "Merge the 14 on my real board", to: "merged" }
      ]
    },
    recovery: {
      number: "15",
      title: "Same title. Different company.",
      paragraphs: [
        "You restore the backup into a test board and check that the cards and their notes came back. The cleanup still wants to merge the two Customer Success Manager cards. They’re two different jobs. You skip that pair and check the rest. The board stays cluttered until you finish checking."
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
        "Your friend wants to see the code and how you got it working. The AI offers to publish the project to GitHub. You already searched the files you can see and took out the private notes.",
        "You can keep the project history so your friend can follow the changes, or give them a fresh copy with sample jobs. The fresh copy covers what works today. If your friend wants to know how you got there, you’ll have to retrace it with them."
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
        "You let the assistant prepare a separate copy with sample listings. You look through the files and the history you’re about to share, then publish that copy yourself. Your friend gets the code and the screenshot, but not the earlier versions that show how you built it."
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
        "Your friend asks if they can try it without installing anything. You’ve already got a link for the working version, and the hosting dashboard calls it a preview. Your friend has ten minutes before work.",
        "A separate demo with sample jobs will take another half hour. The existing preview shows the workflow you actually use. It also has the troubleshooting page you built to see why a listing didn’t import."
      ],
      aside: "I’ve had to check this on my own projects. Starting a tool on my laptop told me where it was running. I still needed to check who could connect to it.",
      choices: [
        { id: "safe-preview", label: "Make a fake-data demo first", to: "ending" },
        { id: "share-dev", label: "Send the preview link while they have time to try it", to: "ending" }
      ]
    },
    safe: {
      number: "54",
      title: "You built the thing",
      paragraphs: [
        "Your friend tries the tracker. You’ve got a working board and a list of things to finish before it can do everything you imagined.",
        "Some of your choices took longer or left work for tomorrow. They also gave you places to check what would happen before handing it more access."
      ],
      choices: []
    },
    mixed: {
      number: "59",
      title: "Useful, with a few loose ends",
      paragraphs: [
        "Your friend tries the tracker. Some shortcuts saved you time, and some checks made the next step slower. Both show up when you open the board again.",
        "The app’s useful already. There are a few things to put right before you trust it with more."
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
      title: "Perplexity’s account of a hunt for credentials",
      url: "https://www.perplexity.ai/en-GB/hub/blog/how-perplexity-defended-against-an-autonomous-ai-attacker",
      note: "Perplexity reports two weeks of activity with a peak of over 200 requests per second. It says its controls blocked access to its private systems and that the same campaign found a usable credential in another company’s Git history."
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
    "Now imagine the key is in the code you’re about to share. Then you decide to finally publish your glorious product and that api key goes right out where anyone can take it and use it to run up your AI bill or get access to tools and information they shouldn't. If the key was in an earlier version of your code, taking it out of today’s version can still leave a copy in the history. Revoke the exposed key with the provider, then put its replacement where only your server can read it. Give it just the permissions the app needs.",
    "While I was writing this, I checked my own laptop. A browser terminal and a dashboard with private work details both answered from another network on that same machine. Neither asked for a login. The terminal was read-only. The dashboard didn’t log visits, so I couldn’t tell who might’ve looked at it.",
    "I turned both off and tried them from the same network again. This time, the connections were refused. I also removed a media app’s public sharing setting after I couldn’t confirm it worked from the public internet.",
    "A second review found a site serving its whole project folder, including its Git history. I saved the logs and took the site offline. The logs I had showed no requests for those development files. If I bring that site back, I’ll give it a folder with only the files visitors should see.",
    "I checked this newsletter’s public Git history too. An old commit message had a link to a working session. I found it in the messages that travel with the history, even though the current files didn’t have it. I couldn’t tell from that check who could open the session.",
    "I finally checked the laptop’s actual firewall rules with administrator access. Incoming traffic was allowed by default, and several apps still listened on every network interface. That told me what the laptop would accept. I still couldn’t say what someone could reach through my router.",
    "I moved five apps behind the laptop’s own local address, then checked that they still opened there. One already had a private remote link. I checked that the private link still worked after the direct port stopped answering from a neighboring network.",
    "I found another private link that still pointed to a port with nothing running on it. If I started a different app on that port, the old link could make the new app reachable. I removed the stale link and checked the five I kept. Two app pages loaded, and all three protected pages I tried rejected requests without credentials.",
    "Two apps still needed to work over home Wi‑Fi. I added a rule for those two, tied to the home Wi‑Fi profile. Both apps still responded on the laptop. A neighboring network I hadn’t allowed could no longer connect, and both connections timed out when I tried from an off-site server over IPv4. I still needed to check from a separate home Wi‑Fi device and from off-site over IPv6.",
    "My assistant also printed two secrets while it was checking a config file. I restored a backup with networking turned off, moved the database onto its own network, and changed its password. The app connected with the new password. The old one failed.",
    "The second secret was the app’s encryption key. It protected two records the app uses for OAuth access tokens. I rehearsed the change on an isolated copy, backed up the live database, and then rotated the live key. The original signing keys stayed in place. The live app could read both records with the new key, the old key failed on both, and the app’s health check passed."
  ],
  ending(history) {
    const exposure = ["paste-key", "follow-repo", "run-on-laptop", "grant-inbox", "publish-history", "share-dev"].filter(id => history.includes(id)).length;
    const recoveryPressure = ["alert-only", "bulk-cleanup"].filter(id => history.includes(id)).length;
    if (exposure >= 4 || (exposure >= 3 && recoveryPressure === 2)) return "consequence";
    return exposure + recoveryPressure === 0 ? "safe" : "mixed";
  },
  results(history) {
    const choices = new Set(history);
    const spent = choices.has("alert-only") ? 18.40 : 0.38;
    const work = {
      "local-secret": 12,
      "cap-import": 8,
      "review-repo": 20,
      "isolate-demo": 18,
      "draft-only": 10,
      "test-restore": 24,
      "clean-repo": 16,
      "safe-preview": 30
    };
    const repairs = {
      "paste-key": [12, "Revoked and replaced one key."],
      "alert-only": [8, "Stopped the retry loop. The $5 alert ended in an $18.40 bill."],
      "follow-repo": [22, "Rolled back a sharing change and checked who could open the board."],
      "run-on-laptop": [95, "Lost access to the laptop for the evening while you checked and cleaned it."],
      "grant-inbox": [27, "One recruiter got a private note. You froze automatic replies and sent a correction."],
      "bulk-cleanup": [35, "One job card disappeared in the merge. You rebuilt its notes from email."],
      "publish-history": [41, "One deleted interview note turned up in the public history. You took the repo down."],
      "share-dev": [19, "The preview exposed 12 real applications. You pulled the link and removed the debug page."]
    };
    const selected = entries => Object.entries(entries).filter(([id]) => choices.has(id)).map(([, item]) => item);
    const cleanup = selected(repairs);
    return {
      spent,
      preparationMinutes: selected(work).reduce((total, amount) => total + amount, 0),
      cleanupMinutes: cleanup.reduce((total, [amount]) => total + amount, 0),
      consequences: cleanup.map(([amount, description]) => ({ amount, description })),
      deferred: [
        choices.has("cap-import") && "82 listings still need importing.",
        choices.has("review-repo") && "The reminder feature is still waiting.",
        choices.has("draft-only") && "You’re still checking the inbox and sending replies yourself.",
        choices.has("safe-preview") && "Your friend could try the sample board. The real workflow still needs a test."
      ].filter(Boolean)
    };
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
    const sacrifices = {
      "local-secret": "Private key setup took a few extra minutes, but the real key stayed out of the chat.",
      "cap-import": "The limited import left most of your listings for later. It also gave you a place to catch retries before scaling up.",
      "review-repo": "You got the duplicate check but postponed the reminder feature while you reviewed the changes.",
      "isolate-demo": "The isolated demo cost setup time and couldn’t test real jobs. You kept the idea without bringing the download onto your everyday laptop.",
      "draft-only": "Your sample test kept sending in your hands. You still have to watch your inbox and handle each reply.",
      "test-restore": "Testing the restore and checking pairs took time. It also let you catch two different jobs before they were merged.",
      "clean-repo": "Your friend got sample code without the original development history. Preparing that copy took extra work.",
      "safe-preview": "The sample demo took longer and couldn’t show your actual workflow. It also kept real application data off that demo."
    };
    for (const [id, text] of Object.entries(sacrifices)) if (history.includes(id)) paragraphs.push(text);
    paragraphs.push("You still have a tracker. Now you know which parts need your attention next.");
    return paragraphs;
  }
};
