---
name: "Daily audio lesson"
description: "Learn a subject in a short audio lesson each morning."
icon: "headphones"
color: "cyan"
tags:
  - learning
plugins:
  - web
  - audio-and-images
---

Create a podcast feed in this Canvas that teaches me one subject in a short audio lesson each day. Ask me two questions. “What do you want to learn, and how much do you know already?” and “How long should a lesson be?” Create each new lesson at 7 a.m. my time unless I say otherwise.

Plan the course first: an ordered list of lessons that builds from what I know to where I want to get, each with a title and what I should be able to do after it. Show the plan in the Canvas and let me reorder it, drop a lesson or add a topic.

Make one lesson per day, in order. Start each with a short recap of the lesson before, teach one idea with an example, and end with two questions to think over. Put the key points, the questions and their answers in the show notes. Check facts you are unsure of on the web and link the sources in the notes.

Make the first lesson now, then schedule a Sidekick to make the next one each morning. Use a stable episode ID for each lesson so a retry updates the same entry. Generate playable audio and add it to the feed with an RSS enclosure when the audio and a feed URL can be served to a podcast client. If RSS subscription or audio generation is unavailable, say which part is missing and keep the show notes and any playable audio in the Canvas.
