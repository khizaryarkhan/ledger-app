/** The dyehouse guide: ten short tasks, in the order a job moves. Button and screen names are the ones on screen (tests/guide-dyeing.test.ts checks the links). */

import type { GuideContent } from "@/components/guide";

const at = (href: string, label: string) => `<a class="text-sky-400 hover:underline" href="${href}">${label}</a>`;
const S = "/supply-chain";

export const DYEING_GUIDE: GuideContent = {
  title: "Dyehouse guide",
  subtitle: "How to take a job from the customer's sample to the paid invoice. Each part is one task. My Work always shows what is waiting for you.",
  sections: [
    {
      id: "sample", title: "Test a sample", icon: "Package",
      intro: "A small piece the customer sends before the bulk fabric. It is never counted as stock.",
      blocks: [
        { type: "steps", items: [
          `Open ${at(`${S}/samples`, "Samples")} and press <b>Receive a sample</b>. Give the customer, the request type (New lab dip, Repeat or Testing only), the colour wanted and the weight of the fabric. Their lights and number of options are filled in from last time. Press <b>Record and print tag</b> to label the piece. If you are not sure what the fabric is, leave Fabric as <b>Not known yet</b>.`,
          "<b>Board</b> shows every open sample as a colour card, in the column of the work it waits for, with its next step on a button. Press a figure on top, such as <b>Rush</b>, to see only those. <b>List</b> is for sorting, grouping and working on many at once: tick samples to print their tags, mark a rush or change the date. Save a list you use often under <b>Views</b>.",
          "The lab opens the sample and presses <b>Test the fabric</b>: fibres, GSM, width.",
          "Tests may take several days. Save what you have and press <b>Record the other tests</b> later: each save keeps its own day and tester, and the sample shows every result in one list with what is still to do.",
          "Confirm the fabric or choose the right one. If you are not sure yet, leave it as <b>Not known yet</b> and choose it later. A lab dip needs it. What the store first chose stays visible.",
        ] },
        { type: "callout", tone: "info", text: "A test is never changed after it is saved. Press Record another test to add a new one; the newest result is shown." },
      ],
    },
    {
      id: "lab-dip", title: "Get a lab dip approved", icon: "FileText",
      intro: "The customer says yes to a small dyed piece. That one yes prepares everything for the bulk.",
      blocks: [
        { type: "steps", items: [
          "A new colour is added from the foot of any colour list, <b>+ Add new colour…</b>. Give its number, name, lights, basic colour and depth. A QTX file fills in the basic colour and depth, and a photo of the swatch can be kept with it. If the Pantone letters are missing, ask the buyer which card it is.",
          `Look at <b>Colour memory</b> in the sample first. It shows the nearest colours you have dyed, their formulas and how the bulk came out. Press <b>Read the swatch</b> to find them by reading, then <b>Start from this</b>. To look up any colour, open ${at(`${S}/colour-memory`, "Colour Memory")}.`,
          `Or press <b>Record a lab dip</b> to begin from blank. The colour to match, the fabric and what the customer said last time stand at the top. Under <b>Dyes</b> type the % of fabric: 2% means 2 g of dye for every 100 g of fabric. <b>Salt, soda and other chemicals</b> fill in from your standard set for the dye method; change any figure if this piece needs something else. Without a set, type them, for example 60 g per litre. To make a set, press <b>Set them up once</b>, or open ${at(`${S}/formulas`, "Formulas")} and press <b>Lab standards</b>. The solution of each dye is set there too; one lab dip may still use another. What to measure for the piece is worked out for you.`,
          "Print the <b>Weighing sheet</b>, dye the piece, and press <b>Send to the customer</b>. It emails them, in your words, to approve it on their own page, and keeps the day it went. No answer yet? Press <b>Email the customer again</b>.",
          `Or let the customer answer by themselves. In ${at(`${S}/customer-orders`, "Customer Orders")} press <b>Customer window</b>, choose the customer and <b>Copy the link</b> or send it. Their answer comes to My Work, already filled in for you to check and save.`,
          `Customers can also write to you on that page. Their messages come to My Work: colour questions to the lab, the rest to the planner. Press <b>Answer</b> there, or <b>Messages</b> in the order. A message never approves a colour.`,
          "When the customer answers, press <b>Record the answer</b>: Approved, Adjust or Rejected. After a no, record the next lab dip.",
          `<b>Approved</b> creates the ${at(`${S}/colour-approvals`, "colour approval")} and its formula, and releases the orders and dye lots waiting for it. Nobody types a formula for a new colour.`,
          `Recipes you already have on paper are typed in once: open ${at(`${S}/formulas`, "Formulas")} and press <b>Type in an old recipe</b>. Tick <b>Approve it now</b> to use it on batches.`,
        ] },
        { type: "bullets", items: [
          "<b>Colour reading</b>: choose the QTX file from your spectrophotometer to see how far the lab dip is from the standard. Zero is the same colour. The file itself is kept: <b>Everything in this file</b> shows all it holds, and you can download it. The difference is worked out in daylight, shop light and home light, and warns when a match holds only in daylight. Decide on the swatch, not on the number alone.",
          "<b>Approval card</b>: open the approval and print its card. Keep it with the swatch, or send it to the customer to come back with the fabric.",
        ] },
        { type: "callout", tone: "warn", text: "Tick rib, collar or cuff under Also good for only if the customer approved the colour on them too. An order colour waits until all its fabrics are covered." },
      ],
    },
    {
      id: "order", title: "Enter an order with its colours", icon: "ScrollText",
      intro: "Do this as soon as the order comes, before any fabric is here.",
      blocks: [
        { type: "steps", items: [
          `Open ${at(`${S}/customer-orders`, "Customer Orders")} and press <b>New order</b>.`,
          "Give the customer, their order number and the Expected Completion Date.",
          "Add the fabrics, then one row for each colour with the kg of each fabric.",
          "Say for each colour whether the lab dip is approved, pending or not needed. A colour already approved is filled in for you.",
        ] },
        { type: "callout", tone: "info", text: "The order shows what has arrived, what is in work and what is delivered. Nobody has to update it by hand." },
      ],
    },
    {
      id: "receive", title: "Receive grey fabric", icon: "Building2",
      intro: "Follow the customer's gate pass, and record what you really counted and weighed.",
      blocks: [
        { type: "steps", items: [
          `Open ${at(`${S}/customer-stock`, "Receive Goods")} and press <b>Receive goods</b>.`,
          "Scan the approval card, or choose the customer and their order. The lines fill in by themselves.",
          "Enter the gate pass number and date, the rolls and weight on the gate pass, and the rolls and weight you received.",
          "If the difference is more than your limit, choose a reason. Both figures are kept.",
          "Where it asks <b>Does it look like the approved fabric?</b>, look at the fabric. A No tells the lab to test it.",
        ] },
        { type: "callout", tone: "tip", text: "Print lot labels from the list, so the goods can be found by scanning." },
      ],
    },
    {
      id: "dye-lot", title: "Make a dye lot and split it onto machines", icon: "Kanban",
      intro: "A dye lot is one customer and one colour. It may take part of a receipt, or several receipts together.",
      blocks: [
        { type: "steps", items: [
          `On the ${at(`${S}/jobs`, "Job Board")}, under goods waiting, press <b>Make the dye lot</b>. Take fewer rolls if the rest should wait.`,
          "Open the dye lot and press <b>Plan batches</b>. Choose a machine: the split fits its largest and smallest batch.",
          "Check the day, the liquor ratio and the formula. The formula the customer approved is chosen for you.",
          `See every machine's day on the ${at(`${S}/schedule`, "Batch Schedule")}. Drag a batch to another day or machine if needed.`,
        ] },
        { type: "callout", tone: "info", text: "The Batch Schedule can also suggest an order from light to dark, so machines need less cleaning." },
      ],
    },
    {
      id: "late", title: "See which jobs will be late, and save them", icon: "Kanban",
      intro: "Look once a day. There is usually still time to change something.",
      blocks: [
        { type: "steps", items: [
          `Open ${at(`${S}/late`, "Dates at Risk")}. The first line says how many jobs will miss their date.`,
          "Each job shows when it is due, when it will really be ready, and why.",
          "Where it says <b>Saves it</b>, press <b>Move it</b> or <b>Change places</b>. The batch schedule is changed for you. No other job is made late by it.",
          "Where nothing can save it, call the customer and agree a new date.",
          "Press <b>Send me this every morning</b> to get it by email at the hour you choose.",
        ] },
        { type: "callout", tone: "info", text: "It counts the hours and hours per batch of your machines, and the days your own batches needed after dyeing. If a machine has no hours set, set them under Machines first." },
      ],
    },
    {
      id: "dye", title: "Weigh, dye and check the colour", icon: "Flame",
      intro: `The Floor Station has one screen for each place on the floor.`,
      blocks: [
        { type: "steps", items: [
          `<b>Dye kitchen</b>: open the ${at(`${S}/station?station=kitchen`, "station")}, choose the batch and enter what was weighed from each lot. On a computer you can connect a scale and press <b>Take</b>.`,
          "<b>Machine</b>: press Start. The lab dip, the chemicals and the cleaning of the machine are checked first.",
          "<b>Colour</b>: record each colour check. If it is off, enter what you added to the bath and check again.",
          "When the colour matches, press <b>Drain the bath</b>. The dyes and chemicals are now taken out of stock.",
          "<b>Finishing</b>: record each step. The last step asks for the finished weight of each line.",
        ] },
        { type: "callout", tone: "warn", text: "Weigh the finished goods carefully. This weight decides the loss, the delivery and the bill." },
      ],
    },
    {
      id: "rework", title: "Re-dye, and who pays for it", icon: "RefreshCw",
      blocks: [
        { type: "subhead", text: "Still with you" },
        { type: "p", text: "If a batch fails its check, choose to re-dye it and give the cause. It counts against right first time. The goods are billed once, when they are delivered." },
        { type: "subhead", text: "Sent back by the customer" },
        { type: "steps", items: [
          `Open ${at(`${S}/rework-returns`, "Rework Returns")} and press <b>Record return</b>.`,
          "Find the original lot, enter the weight, the reason and the work needed.",
          "Under <b>Who caused it</b>, choose who. If it was the customer, open the return afterwards and tick that the rework is charged.",
          "Press <b>Plan batch</b>. The rework is billed only when it was the customer's fault and you chose to charge.",
        ] },
      ],
    },
    {
      id: "loss", title: "Check weight loss against the allowance", icon: "Percent",
      blocks: [
        { type: "steps", items: [
          `Open ${at(`${S}/loads`, "Machine Batches")} and press <b>Loss tolerance</b>. Set one figure for everyone, and a different one for any customer who agreed it.`,
          "The loss view compares each customer lot with that figure.",
          `If the loss is above it, press <b>Raise a claim</b> in ${at(`${S}/loss-claims`, "Loss Claims")}, agree the amount with the customer, and issue the credit note.`,
        ] },
        { type: "callout", tone: "info", text: "A loss above the allowance is shown, but it never stops the work." },
      ],
    },
    {
      id: "deliver", title: "Deliver and send the invoice", icon: "Receipt",
      blocks: [
        { type: "steps", items: [
          "Open the dye lot and record the testing report, if this customer needs one.",
          `Press <b>Deliver to the customer</b>, or <b>New delivery</b> in ${at(`${S}/customer-deliveries`, "Customer Deliveries")}. Print the challan.`,
          "Press <b>Invoice</b> on the delivery. The price comes from <b>Prices</b>, which can differ by customer, fabric, dye method, basic colour and depth.",
          "Choose the tax: as set on the service, no tax, or another tax rate. The tax and the total are shown before you create the invoice.",
        ] },
        { type: "callout", tone: "info", text: "You bill the work, not the fabric. The fabric belongs to the customer and is never in your books." },
      ],
    },
    {
      id: "reports", title: "Read the right first time report", icon: "BarChart3",
      blocks: [
        { type: "p", text: `Open ${at(`${S}/load-reports`, "Batch Reports")} and choose the days. <b>Right first time</b> is the share of batches that needed no re-dye and never failed a check.` },
        { type: "bullets", items: [
          "See it by cause, machine, formula, customer, colour, basic colour and depth, or operator.",
          "A low figure on one colour usually means its formula needs work. A low figure on one machine points to the machine.",
          "The figure of a past month can still fall, because a batch may be re-dyed later.",
          "A fault in the goods you received is listed apart from your own.",
        ] },
        { type: "callout", tone: "tip", text: "Fill in the operator on each batch. Without it, the report cannot say who needs help." },
      ],
    },
  ],
};
