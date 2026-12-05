---
name: "Fitness challenge"
description: "Set a challenge with friends or family, log your days and see who is ahead."
icon: "medal"
color: "fuchsia"
tags:
  - health
plugins:
  - push-notifications
group: true
---

Build a fitness challenge in this Canvas that anyone with access can join. Ask me three things at most. “What is the challenge: steps, minutes of exercise, workouts, distance, something else?”, “How long does it run, and is there a daily or weekly target?” and “Who is taking part?”

Give each person one field to log today's number, sized for a phone, and let them fix an earlier day. Let someone join by logging their first entry. Record each entry under the person who made it.

Show a leaderboard at the top: each person's total, their best day, their current run of days on target, and how far they are behind the person ahead. Show the group's combined total and the days left. Under it, show a chart of each person's days across the challenge. Count each day by the dates of the challenge in my time zone, and work out the days left from the current date.

Store the challenge and every entry in shared data so updates show up for everyone with access, and keep every entry when two people log at the same time. Set up a Sidekick that sends one push notification each Sunday evening with the standings and who moved up, and one on the last day naming the winner. When the challenge ends, keep the final board and let me start a new one with the same people.
