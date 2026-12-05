---
name: "Orders and returns"
description: "See every online order, when it arrives and the last day to return it."
icon: "shopping-bag"
color: "amber"
tags:
  - shopping
connectors:
  - google-mail-and-calendar
plugins:
  - web
  - push-notifications
---

Build a page of my online orders in this Canvas from my email. If Gmail is not connected yet, show me how to connect it and build nothing until it is. Ask me to reply here once it is connected. Ask no other setup questions.

Find order confirmations, dispatch notices, delivery notices, and return and refund emails. Make one row per order with the shop, what I bought, the total, and its state: ordered, dispatched, delivered, return started or refunded. Move an order on when a later email says so, and link the tracking page and the emails. Treat several emails about one order as one row.

For each delivered order, show the last day to return it. Use the return window the shop's emails state. Where they state none, look up the shop's return policy on the web, mark the date as an estimate, and link the policy. Show what is arriving at the top, then the returns that close soonest, then the refunds I am still waiting for and how many days each has taken.

Fill the page from the last two months of mail now. Set up a Sidekick that updates it as new mail arrives and sends a push notification three days before a return window closes. Work out every count of days from the current date, and tell me how often the page really updates.
