# Testing Report and Delivery Challan (design for approval, 23 Dec 2026)

Nothing here is built. Both are custody records: nothing posts to the books.
Based on the sample documents (testing reports 8559-E, 7817-E, 8249-E; challans DCD-020153, DCD-020168, DCD-020200).

## 1. Testing report

**One report per dye lot, with a column per fabric line** (body, rib, tape). Number `TR-`. A re-test makes a new revision; old ones are kept.

| Block | Fields | Where it comes from |
|---|---|---|
| Header | Exporter, shade, dye lot, process, fabric, machine(s), date, tested by | Filled from the lot |
| GSM and width | Required, finished, difference | Required from the gate pass; finished pre-filled from the last finishing step, editable by the lab |
| Dimensional stability | Length %, Width %, Torque % (minus = shrinkage) | Typed by the lab |
| Fastness | Wash: colour change, staining. Rubbing: dry, wet. Grades 1 to 5 in half steps | Typed |
| Chemical | Core pH | Typed |

**Limits.** A GSM tolerance already exists in Receiving settings. Add, per exporter with an organisation default: width tolerance,
length and width shrinkage limit, torque limit, minimum fastness grades, pH range. A blank limit means "recorded only": no verdict is invented.

**Verdict.**

| Result | When | Dispatch |
|---|---|---|
| Pass | Every figure with a limit is inside it | Allowed |
| Hold | A limited figure is missing, or the lab chooses Hold | Blocked |
| Fail | A figure is outside its limit | Blocked until re-tested or re-dyed |

An admin may pass a Fail with a written reason (the exporter accepted it), printed on the report.
The verdict is recorded as a check on each of the lot's batches, so the existing delivery block applies.

**Report required before dispatch** is a setting per exporter. It is off by default, so nothing changes until it is turned on.

**GSM history.** Each passed report keeps finished GSM and width against material, required GSM, width form and shade.
Receiving and finishing show what was achieved last time.

**Print** cites AATCC TM135 for dimensional change. The sample forms cite AATCC 61-2A, which is a wash fastness method.

## 2. Delivery challan

Built on today's Customer Deliveries (same record, same loss release, same invoicing and void), not a second system.

**Entry:** choose the exporter, then tick finished dye lots. Each lot opens into its lines with rolls and kg to send.

**Print, grouped by dye lot with a Lot Wise Total and a grand total:**

`PO / Style | Our lot | Exporter's lot | Style | Ref | Fabric | Colour | Process | Rolls | Grey Wt | Finished Wt | Wast. kg | Wast. %`

| Rule | Proposal |
|---|---|
| Grey Wt | The exporter's existing wastage basis (gate pass or received weight) |
| Wastage | Grey minus finished; % of grey |
| Negative wastage | Allowed, shown with a minus sign, warned on screen |
| Partial delivery | Grey is shared by finished kg sent; the last delivery takes the remainder, so totals add back exactly |
| Rework | Printed as "Rework" under the same lot, against the returned weight, never billed again |
| Frozen | Rolls, grey and finished are stored when posted, so a reprint never changes |
| Gate | Needs a finished batch, no Hold or Fail, and a passed report where the exporter requires one |

Also on the challan: vehicle, driver, the exporter's gate pass numbers and signature boxes. No prices.
New data: rolls and grey weight on each delivery line; vehicle and driver on the delivery.

## To decide

1. Is the testing report one per dye lot (proposed), or one per batch?
2. Who may pass a Fail: admin only (proposed), or also the lab?
3. When an exporter has no wastage basis set, is grey weight the gate pass figure or what you weighed?
4. Do you weigh finished rolls one by one, or is a count and total per line enough (proposed)?
5. Should the challan number continue your `DCD-` series, and from which number?

Order: build the testing report first, because the challan's dispatch gate depends on it.
