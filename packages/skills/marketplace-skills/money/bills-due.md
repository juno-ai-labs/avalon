---
name: "Bills due"
description: "See every bill, when it is due and whether it is paid."
icon: "receipt"
color: "red"
tags:
  - money
connectors:
  - google-mail-and-calendar
plugins:
  - push-notifications
---

Build a page of my bills in this Canvas from my email. If Gmail is not connected yet, show me how to connect it and build nothing until it is. Ask me to reply here once it is connected. Ask only “Which bills should I look for: rent or mortgage, utilities, phone, internet, insurance, credit cards, anything else?”

Find the statements, bills and payment receipts for those. Make one row per bill for each period with who it is from, the amount, the due date, and a link to the email. Read each whole thread and mark a bill paid when a receipt or confirmation says so. When a bill is paid automatically, say so and show the date the money will be taken.

Show what is overdue at the top, then what is due in the next two weeks, then the rest of the month, with the total still to pay. For each biller, show how this bill compares with the last one, and flag a jump. Let me mark a bill paid by hand and add a bill that never arrives by email.

Fill the page from the last three months of mail now. Set up a Sidekick that updates it as new mail arrives and sends a push notification when a bill is due within three days and is not marked paid. Work out every count of days from the current date, and tell me how often the page really updates.
