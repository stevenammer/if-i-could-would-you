// Starter plans for the shortcut (round 10): a tap fills a draft plan with no AI call. Taken from Muse's tuning specs
// (muse/issue7_specs.json s01, s06, s11, s16, s20, s24), check scripts removed. Readers edit every field.
export const STARTERS = [
 {
  "id": "s01",
  "type": "reveal",
  "label": "A surprise reveal",
  "note": "",
  "spec": {
   "title": "Birthday Reveal for Maya",
   "for_whom": "Maya, my sister",
   "moment": "her birthday",
   "look": "warm, gold and cream, big friendly type",
   "words_to_include": [
    "Happy birthday, Maya!"
   ],
   "out_of_scope": [
    "saving anything between visits",
    "sound"
   ],
   "behaviors": [
    {
     "id": "b1",
     "when": "they tap the wrapped gift box",
     "then": "the hidden message area becomes visible and shows the birthday message"
    },
    {
     "id": "b2",
     "when": "they tap 'seal it back up' after the reveal",
     "then": "the message area is hidden again, so the gift is reset to its starting state"
    }
   ]
  }
 },
 {
  "id": "s06",
  "type": "jar",
  "label": "A jar of little notes",
  "note": "",
  "spec": {
   "title": "Reasons I Like You Jar for Ben",
   "for_whom": "Ben, my brother",
   "moment": "just because",
   "look": "cozy, mason-jar colors, handwritten feel",
   "words_to_include": [
    "You always share your fries.",
    "Your laugh fixes bad days.",
    "You taught me to ride a bike."
   ],
   "out_of_scope": [
    "saving favorite notes between visits"
   ],
   "behaviors": [
    {
     "id": "b1",
     "when": "they tap 'draw a note'",
     "then": "the drawn count readout shows 1 and the message area shows one of the reason notes"
    },
    {
     "id": "b2",
     "when": "they tap 'keep this note' after drawing a note",
     "then": "the kept count readout shows 1"
    },
    {
     "id": "b3",
     "when": "they tap 'put the notes back' after drawing a note",
     "then": "the drawn count readout resets to 0 and the message area shows the starting placeholder again"
    }
   ]
  }
 },
 {
  "id": "s11",
  "type": "trivia",
  "label": "A trivia quiz about them",
  "note": "",
  "spec": {
   "title": "Trivia about Sam",
   "for_whom": "Sam, my brother",
   "moment": "his birthday",
   "look": "bright, playful",
   "words_to_include": [
    "Happy birthday, Sam!"
   ],
   "out_of_scope": [
    "saving scores between visits"
   ],
   "behaviors": [
    {
     "id": "b1",
     "when": "they tap the correct answer to question 1",
     "then": "the score goes from 0 to 1"
    },
    {
     "id": "b2",
     "when": "they tap a wrong answer to question 2",
     "then": "the score does NOT change; it stays 1"
    },
    {
     "id": "b3",
     "when": "they tap 'play again' after answering",
     "then": "the score resets to 0"
    }
   ]
  }
 },
 {
  "id": "s16",
  "type": "countdown",
  "label": "A countdown to a big day",
  "note": "",
  "spec": {
   "title": "Countdown to Zoe's Party",
   "for_whom": "Zoe, my partner",
   "moment": "her birthday party",
   "look": "festive, balloons, sky blue and coral",
   "words_to_include": [
    "Party time, Zoe!"
   ],
   "out_of_scope": [
    "real party address",
    "rsvp forms"
   ],
   "behaviors": [
    {
     "id": "b1",
     "when": "the page loads",
     "then": "the days-left readout shows a whole number of days and the party message is hidden"
    },
    {
     "id": "b2",
     "when": "they tap 'peek at the party message'",
     "then": "the party message becomes visible as a preview, even though the countdown is still running"
    },
    {
     "id": "b3",
     "when": "they tap 'hide the message again' while previewing",
     "then": "the party message is hidden again and the days-left readout still shows a whole number"
    }
   ]
  }
 },
 {
  "id": "s20",
  "type": "chores",
  "label": "A chore chart",
  "note": "Resets when you reload.",
  "spec": {
   "title": "Household Chore Chart for Noah",
   "for_whom": "Noah, my roommate",
   "moment": "our weekly apartment reset",
   "look": "clean, checklist style, blue and white",
   "words_to_include": [
    "Apartment reset complete!"
   ],
   "out_of_scope": [
    "saving the chart between visits",
    "assigning chores to anyone else"
   ],
   "behaviors": [
    {
     "id": "b1",
     "when": "they tap the first chore to mark it done",
     "then": "the done count readout shows 1"
    },
    {
     "id": "b2",
     "when": "they tap the second chore after the first",
     "then": "the done count readout shows 2"
    },
    {
     "id": "b3",
     "when": "they tap 'new day' after marking a chore done",
     "then": "the done count readout resets to 0"
    }
   ]
  }
 },
 {
  "id": "s24",
  "type": "game",
  "label": "A tiny game",
  "note": "",
  "spec": {
   "title": "Catch the Star for Kai",
   "for_whom": "Kai, my friend",
   "moment": "a silly birthday challenge",
   "look": "night sky, navy and gold",
   "words_to_include": [
    "You caught a star, Kai!"
   ],
   "out_of_scope": [
    "timers",
    "saving high scores"
   ],
   "behaviors": [
    {
     "id": "b1",
     "when": "they tap the star",
     "then": "the score goes from 0 to 1"
    },
    {
     "id": "b2",
     "when": "they tap the empty sky after catching the star",
     "then": "the score does NOT change; it stays 1"
    },
    {
     "id": "b3",
     "when": "they tap 'play again' after scoring",
     "then": "the score resets to 0"
    }
   ]
  }
 }
];
