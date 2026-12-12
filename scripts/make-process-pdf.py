"""Builds the client-facing explanation of the buyer extraction process."""

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    KeepTogether,
    ListFlowable,
    ListItem,
    NextPageTemplate,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

OUT = "COTONEX_Buyer_Extraction_Process.pdf"

INK = colors.HexColor("#1C1A2E")
ACCENT = colors.HexColor("#443C5E")
MUTED = colors.HexColor("#6B6880")
RULE = colors.HexColor("#D9D6E3")
WASH = colors.HexColor("#F4F2F8")
GREEN = colors.HexColor("#1F7A52")

styles = getSampleStyleSheet()


def style(name, **kw):
    base = kw.pop("parent", styles["Normal"])
    return ParagraphStyle(name, parent=base, **kw)


BODY = style("body", fontName="Helvetica", fontSize=9.8, leading=15,
             textColor=INK, spaceAfter=7, alignment=TA_LEFT)
LEAD = style("lead", parent=BODY, fontSize=11.5, leading=17.5,
             textColor=ACCENT, spaceAfter=11)
H1 = style("h1", fontName="Helvetica-Bold", fontSize=15.5, leading=20,
           textColor=INK, spaceBefore=17, spaceAfter=3)
H1N = style("h1n", fontName="Helvetica-Bold", fontSize=9, leading=12,
            textColor=ACCENT, spaceBefore=17, spaceAfter=1)
H2 = style("h2", fontName="Helvetica-Bold", fontSize=10.8, leading=14,
           textColor=INK, spaceBefore=11, spaceAfter=3)
SMALL = style("small", parent=BODY, fontSize=8.6, leading=12.6, textColor=MUTED)
CELL = style("cell", fontName="Helvetica", fontSize=8.7, leading=12.3, textColor=INK)
CELLB = style("cellb", parent=CELL, fontName="Helvetica-Bold")
CELLM = style("cellm", parent=CELL, textColor=MUTED)
QUOTE = style("quote", parent=BODY, fontName="Helvetica-Oblique",
              leftIndent=10, textColor=ACCENT, spaceBefore=4, spaceAfter=8)

TITLE = style("title", fontName="Helvetica-Bold", fontSize=26, leading=31,
              textColor=INK, spaceAfter=6)
SUB = style("sub", fontName="Helvetica", fontSize=12.5, leading=18,
            textColor=MUTED, spaceAfter=3)


def on_page(canvas, doc):
    canvas.saveState()
    w, h = A4
    canvas.setStrokeColor(RULE)
    canvas.setLineWidth(0.5)
    canvas.line(20 * mm, 15 * mm, w - 20 * mm, 15 * mm)
    canvas.setFont("Helvetica", 7.6)
    canvas.setFillColor(MUTED)
    canvas.drawString(20 * mm, 10.5 * mm, "COTONEX  |  Buyer extraction from company mailboxes")
    canvas.drawRightString(w - 20 * mm, 10.5 * mm, "Page %d" % doc.page)
    canvas.restoreState()


def on_cover(canvas, doc):
    canvas.saveState()
    w, h = A4
    canvas.setFillColor(ACCENT)
    canvas.rect(0, h - 10 * mm, w, 10 * mm, stroke=0, fill=1)
    canvas.restoreState()


def table(rows, widths, head=True, zebra=True):
    data = []
    for r_i, row in enumerate(rows):
        out = []
        for c_i, cell in enumerate(row):
            if isinstance(cell, Paragraph):
                out.append(cell)
            else:
                st = CELLB if (head and r_i == 0) else CELL
                if not head and c_i == 0:
                    st = CELLB
                out.append(Paragraph(str(cell), st))
        data.append(out)

    t = Table(data, colWidths=widths, repeatRows=1 if head else 0, hAlign="LEFT")
    cmds = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("LINEBELOW", (0, 0), (-1, -2), 0.4, RULE),
    ]
    if head:
        cmds += [
            ("BACKGROUND", (0, 0), (-1, 0), WASH),
            ("LINEBELOW", (0, 0), (-1, 0), 0.8, ACCENT),
        ]
    if zebra:
        start = 1 if head else 0
        for i in range(start, len(data)):
            if (i - start) % 2 == 1:
                cmds.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#FAF9FC")))
    t.setStyle(TableStyle(cmds))
    return t


def bullets(items):
    return ListFlowable(
        [ListItem(Paragraph(t, BODY), leftIndent=12) for t in items],
        bulletType="bullet", bulletColor=ACCENT, bulletFontSize=9,
        bulletOffsetY=-1,
        leftIndent=12, spaceAfter=7,
    )


def heading(number, text):
    return [Paragraph(number, H1N), Paragraph(text, H1),
            Spacer(1, 2), rule(), Spacer(1, 7)]


def rule():
    t = Table([[""]], colWidths=[170 * mm], rowHeights=[0.1])
    t.setStyle(TableStyle([("LINEABOVE", (0, 0), (-1, 0), 0.8, RULE)]))
    return t


S = []

# ----------------------------------------------------------------- cover --
S += [
    Spacer(1, 42 * mm),
    Paragraph("How we find your buyers", TITLE),
    Paragraph("Reading six years of company email, and turning it into a buyer database", SUB),
    Spacer(1, 9),
    rule(),
    Spacer(1, 9),
    Paragraph(
        "This document explains, in plain terms, how the COTONEX mailboxes are read, how a "
        "correspondent is judged to be a buyer, what information is captured about them, and "
        "how every single value can be traced back to the email it came from.",
        LEAD),
    Spacer(1, 16),
]

S += [table([
    ["Mail analysed", "82,345 messages across 3 mailboxes"],
    ["Period covered", "January 2021 to December 2026"],
    ["People identified", "12,082 correspondents, of whom 720 wrote to us"],
    ["Buyers found", "470 genuine buyers, at 1,414 companies"],
    ["Supporting quotes", "72,381 - one for every value captured"],
], widths=[42 * mm, 128 * mm], head=False)]

S += [NextPageTemplate("body")]
S += [Spacer(1, 14), Paragraph(
    "Prepared by the COTONEX marketing data team. Figures above are the state of the database "
    "at the time of writing and grow with each additional mailbox.", SMALL)]

S += [PageBreak()]

# ------------------------------------------------------------- section 1 --
S += heading("THE SHORT VERSION", "What this system does")
S += [Paragraph(
    "Six years of email sat in the company mailboxes. Somewhere inside it was every buyer who "
    "had ever written to COTONEX - their name, their company, what they wanted to buy, what was "
    "quoted, what was sampled, what was ordered. None of it was in a database. Finding a past "
    "enquiry meant remembering it and searching by hand.", BODY)]
S += [Paragraph(
    "This system reads all of that mail once, decides who among the correspondents is a buyer, "
    "and writes down everything the correspondence says about them - with the exact sentence "
    "behind each fact, so nothing has to be taken on trust.", BODY)]

S += [Paragraph("The guiding rule", H2)]
S += [Paragraph(
    "Throughout the design, one trade-off was settled deliberately and in one direction: "
    "<b>a doubtful contact in the database is acceptable; a real buyer left out is not.</b> "
    "Where the system must choose between caution and completeness, it chooses completeness, "
    "and marks the uncertainty rather than discarding the record.", BODY)]
S += [Paragraph(
    "This matters because the previous approach did the opposite. It scored each sender and "
    "dropped anything below a threshold, which quietly discarded real buyers - a buyer writing "
    "from a personal Gmail address, for example, or one whose first message was short. One such "
    "contact had written 49 times across two mailboxes and would have been thrown away as a "
    "one-off.", BODY)]

S += [Paragraph("Two passes, not one", H2)]
S += [Paragraph(
    "Reading mail and understanding mail are separated on purpose. The first pass downloads "
    "everything and stores it. The second reads what was stored. This means the expensive, slow "
    "part - fetching from the mail server - happens once, and the understanding can be re-run, "
    "corrected and improved as often as needed without touching the mailboxes again.", BODY)]

S += [PageBreak()]

# ------------------------------------------------------------- section 2 --
S += heading("STAGE 1", "Reading the mailboxes")
S += [Paragraph(
    "Each company mailbox is connected with read-only access. Nothing is ever sent, moved, "
    "deleted or marked as read. The mailbox is read in two steps.", BODY)]

S += [Paragraph("Step one: the index", H2)]
S += [Paragraph(
    "Every message in the mailbox is listed - sender, recipients, everyone copied in, subject, "
    "date, and the short preview line. This is deliberately cheap, so it can cover the entire "
    "history rather than a recent window. There is no date cut-off: the oldest message read so "
    "far is from January 2021.", BODY)]

S += [Paragraph("Step two: the full text", H2)]
S += [Paragraph(
    "For every message that came <i>in</i> to COTONEX, the complete body is downloaded and "
    "stored. Outgoing mail is kept as an index entry only - it is needed to understand the "
    "conversation, but it holds no buyer details to extract.", BODY)]

S += [Paragraph(
    "Both steps can be interrupted and resumed. A dropped connection, an expired token or a "
    "server error pauses the run; restarting continues from where it stopped rather than "
    "beginning again.", BODY)]

S += [Spacer(1, 4)]
S += [table([
    ["Mailbox", "Messages", "Incoming read in full", "Oldest mail"],
    ["reyvanth@cotonex.com", "47,307", "13,945", "Jan 2021"],
    ["admin3@cotonex.com", "26,593", "4,965", "Jul 2022"],
    ["merch7@cotonex.com", "8,445", "4,824", "Mar 2022"],
    [Paragraph("<b>Total</b>", CELLB), Paragraph("<b>82,345</b>", CELLB),
     Paragraph("<b>23,734</b>", CELLB), Paragraph("<b>Jan 2021</b>", CELLB)],
], widths=[55 * mm, 30 * mm, 45 * mm, 30 * mm])]

S += [Spacer(1, 7), Paragraph(
    "Further mailboxes can be added at any time. Each one is read independently, and a buyer "
    "who appears in two mailboxes becomes one record, not two.", SMALL)]

# ------------------------------------------------------------- section 3 --
S += heading("STAGE 2", "Grouping mail into people")

S += [Paragraph(
    "The stored mail is then grouped by email address, so that everything involving one person "
    "is considered together rather than message by message. For each correspondent the system "
    "assembles:", BODY)]

S += [bullets([
    "every message <b>they</b> wrote to COTONEX,",
    "every message <b>COTONEX wrote back</b>, so a request can be told apart from an offer,",
    "every message where they were only <b>copied in</b>, and",
    "the conversation threads they appear in, with dates and message counts.",
])]

S += [Paragraph(
    "People who only ever appear in a To or Cc line are kept, not discarded. They are real "
    "addresses at real companies, and the requirement is explicit that buyer details should be "
    "taken from the From, To and Cc fields alike. They are simply marked as never having "
    "written, so they can be filtered out of day-to-day work and found again when wanted.", BODY)]

S += [PageBreak()]

# ------------------------------------------------------------- section 4 --
S += heading("STAGE 3", "Removing what is provably not a person")

S += [Paragraph(
    "Before any analysis, a narrow filter removes correspondents that can be shown - not "
    "guessed - to be machines or irrelevant services. This is a short list of hard facts, "
    "<b>not a score</b>, and nothing is ever removed on a judgement about industry or "
    "likelihood.", BODY)]

S += [table([
    ["Removed when", "Why it is safe"],
    ["The address is a robot - <font face='Helvetica-Oblique'>noreply, mailer-daemon, "
     "postmaster, bounces, notifications</font> and similar",
     "These addresses cannot receive a reply. Nobody is behind them."],
    ["The domain is a known service - couriers (DHL, FedEx, Maersk), software (Google, "
     "Microsoft, Slack), banks, job boards",
     "An explicit, hand-written list of named companies. No industry guessing: a trim supplier "
     "and a buying house both sound like &quot;not a buyer&quot; to a rule of thumb, and one of "
     "them is a real customer."],
    ["Three quarters or more of their mail is bulk - carrying an unsubscribe link or a bulk "
     "mail marker",
     "Measured across everything they ever sent, never decided from one message."],
    ["Three quarters or more of their mail is automatic - out-of-office and auto-acknowledgement "
     "replies",
     "Same measurement. A buyer who once set an out-of-office is not a robot."],
], widths=[80 * mm, 90 * mm])]

S += [Spacer(1, 9), Paragraph("Why the three-quarters rule exists", H2)]
S += [Paragraph(
    "An earlier version judged each message on its own, and excluded a genuine buyer as an "
    "autoresponder because she had set an out-of-office once in four thousand messages. The "
    "test now runs across a sender's entire history, so a single stray message cannot "
    "disqualify a person.", BODY)]

S += [Paragraph("The deliberate exception: enquiry portals", H2)]
S += [Paragraph(
    "Messages from trade portals and website contact forms - IndiaMART, Alibaba, TradeIndia, "
    "Go4WorldBusiness, WordPress forms and the like - look exactly like automated mail, and the "
    "filter would normally remove them. They are exempted, because a real buyer's enquiry is "
    "sitting <i>inside</i> the automated wrapper. These go through to the next stage with "
    "instructions to pull out the original buyer's name, address and message.", BODY)]

S += [Spacer(1, 6)]
S += [table([
    ["Removed so far", "Count"],
    ["Out-of-office and auto-acknowledgement senders", "601"],
    ["Robot addresses (noreply, bounces, postmaster)", "352"],
    ["Bulk mail and newsletters", "244"],
    ["Known courier, software and service domains", "61"],
    [Paragraph("<b>Total removed</b>", CELLB), Paragraph("<b>1,258</b>", CELLB)],
], widths=[120 * mm, 50 * mm])]

S += [Spacer(1, 6), Paragraph(
    "Every removal is recorded with the reason and the evidence, so the list can be reviewed "
    "and anything taken out in error put back.", SMALL)]

S += [PageBreak()]

# ------------------------------------------------------------- section 5 --
S += heading("STAGE 4", "Reading the conversation")

S += [Paragraph(
    "Everything that survives the filter is read by an AI language model - one correspondent at "
    "a time, with their <b>entire</b> correspondence in front of it, both directions, in order. "
    "Not a single message, not a summary: the whole relationship.", BODY)]

S += [Paragraph(
    "Direction is marked on every message, because it decides meaning. "
    "&quot;Please send a sample&quot; written by the buyer is a request; the same words written "
    "by COTONEX are an offer. Confusing the two would invert the record.", BODY)]

S += [Paragraph("The three rules the model is held to", H2)]

S += [table([
    ["1. Never guess",
     "Fill a field only from words actually present in the mail. Leave it empty when the "
     "correspondence does not say. A missing field is correct; an invented one corrupts the "
     "database."],
    ["2. Every value carries its proof",
     "For each fact, give the exact sentence it came from, copied word for word, not "
     "paraphrased."],
    ["3. Keep the history",
     "Record where the buyer is now, and also every stage they have passed through, oldest "
     "first. A later stage never erases an earlier one."],
], widths=[48 * mm, 122 * mm], head=False)]

S += [Spacer(1, 9), Paragraph("On deciding who counts as a buyer", H2)]
S += [Paragraph(
    "The model is instructed to mark someone as <i>not</i> a buyer only when they plainly cannot "
    "be sold to. Where it is unsure, it must answer yes and flag the record as "
    "&quot;potential buyer - verify&quot;. The instruction given is explicit:", BODY)]
S += [Paragraph(
    "&quot;Missing a real buyer is the one outcome this task must avoid; an extra doubtful "
    "contact is acceptable.&quot;", QUOTE)]

S += [Paragraph("On identity", H2)]
S += [Paragraph(
    "Names, job titles and companies are taken only from the correspondent's own signature. "
    "Business email is full of forwarded headers, quoted replies and other people's signatures, "
    "and a name appearing after a &quot;From:&quot; line or inside a quoted block belongs to "
    "someone else. If a person never writes their own name anywhere, the field is left empty "
    "rather than filled with the nearest name available.", BODY)]

S += [PageBreak()]

# ------------------------------------------------------------- section 6 --
S += heading("STAGE 5", "Checking the work")

S += [Paragraph(
    "A language model can produce a plausible answer that is simply not in the source. That "
    "risk is handled mechanically rather than by trust.", BODY)]

S += [Paragraph("The quote check", H2)]
S += [Paragraph(
    "Every value arrives attached to the sentence it supposedly came from. Before anything is "
    "saved, that sentence is searched for in the actual email text. "
    "<b>If the quote cannot be found, the value is thrown away</b> - not flagged, not saved with "
    "a warning. Discarded.", BODY)]
S += [Paragraph(
    "Across the three mailboxes processed so far, this check caught and rejected "
    "<b>266 invented values</b>. Without it, each one would have entered the database looking "
    "exactly as credible as a true one.", BODY)]

S += [Paragraph("Settling disagreements between colleagues", H2)]
S += [Paragraph(
    "Several people often write from the same company, and each conversation gives its own view "
    "of that company. Early on, the last record processed overwrote the others - which placed a "
    "buying house in France when every one of its seven contacts said India, because one thread "
    "had mentioned a French customer.", BODY)]
S += [Paragraph(
    "Company details are now only ever filled in where they are blank, never overwritten. Where "
    "accounts genuinely conflict, the matter is settled afterwards by weight of evidence across "
    "all of that company's contacts, rather than by whoever happened to be processed last.", BODY)]

S += [Paragraph("Everything stays checkable", H2)]
S += [Paragraph(
    "The supporting quotes are not discarded after use. All 72,381 of them are kept and shown "
    "in the buyer record, each with the subject line and date of the email it came from. Any "
    "figure in the database can be traced to its source in a couple of clicks, by anyone, "
    "without technical help.", BODY)]

S += [PageBreak()]

# ------------------------------------------------------------- section 7 --
S += heading("WHAT IS CAPTURED", "The information held on each buyer")

S += [Paragraph(
    "A field is recorded only when the correspondence actually states it. Blank means the mail "
    "never said - it does not mean the system failed to look.", BODY)]

S += [Paragraph("Contact", H2)]
S += [table([
    ["Full name", "Job title / designation"],
    ["Department", "Email address"],
    ["Any other email addresses used", "Phone number"],
    ["WhatsApp number", "Whether it is a shared or role address"],
], widths=[85 * mm, 85 * mm], head=False, zebra=True)]

S += [Paragraph("Company", H2)]
S += [table([
    ["Company name", "Brand or trading name"],
    ["Type (importer, retailer, buying house...)", "Website"],
    ["Country", "City"],
    ["Full postal address", "Email domain"],
], widths=[85 * mm, 85 * mm], head=False, zebra=True)]

S += [Paragraph("Product interest", H2)]
S += [table([
    ["Product categories", "Specific products"],
    ["Materials and fabrics", "GSM / thread count"],
    ["Sizes", "Colours"],
    ["Prints and designs", "Certifications required"],
    ["Other specifications", ""],
], widths=[85 * mm, 85 * mm], head=False, zebra=True)]

S += [Paragraph("Relationship and status", H2)]
S += [table([
    ["Current stage (one of fifteen)", "Every earlier stage passed through"],
    ["Why that stage was chosen", "Date of first contact"],
    ["Date of last email", "Date they last replied"],
    ["Subject of the most recent mail", "Number of threads and messages"],
    ["A short written summary", "Which mailbox they were found in"],
], widths=[85 * mm, 85 * mm], head=False, zebra=True)]

# Split across a page break this read as three orphaned rows under no heading.
S += [KeepTogether([
    Paragraph("Commercial activity", H2),
    Paragraph(
        "Recorded as separate dated entries, so a buyer with four sample requests has four rows, "
        "not one overwritten field:", BODY),
    table([
    ["Samples", "Requested and sent dates, product, courier, tracking number, status, buyer "
                "feedback, changes still pending"],
    ["Quotations", "Requested and sent dates, reference, product, quantity, minimum order, "
                   "price, currency, validity, negotiation notes"],
    ["Orders", "PO number, date, product, quantity, value, currency, status, shipment details"],
        ["Conversation history", "Every thread: subject, first and last date, messages in and "
                                 "out, topics, outcome"],
    ], widths=[38 * mm, 132 * mm], head=False),
])]

S += [Paragraph("Next step and ownership", H2)]
S += [table([
    ["What happens next", "Who owns it"],
    ["Follow-up date", "Merchandiser handling the account"],
    ["How the lead arrived", "Whether they asked us to stop contacting them"],
], widths=[85 * mm, 85 * mm], head=False, zebra=True)]

S += [PageBreak()]

# ------------------------------------------------------------- section 8 --
S += heading("THE FIFTEEN STAGES", "Where a buyer sits in the pipeline")

S += [Paragraph(
    "Each buyer is placed at one current stage, and keeps the full list of stages they have "
    "passed through. The stage is derived from what the mail says, not set by hand.", BODY)]

stages = [
    ("New enquiry / interested lead", "They have asked about products but nothing has moved yet."),
    ("Active / ongoing communication", "A live back-and-forth conversation."),
    ("Follow-up pending / no buyer reply", "We answered; they have not come back."),
    ("Sample requested / in progress", "A sample has been asked for."),
    ("Sample sent / feedback pending", "Sample dispatched, awaiting their view."),
    ("Sample feedback / rework / rejected", "They have responded to the sample."),
    ("Quotation / price / MOQ discussion", "Commercial terms are being negotiated."),
    ("Current order / PO received", "An order has been placed."),
    ("Repeat / regular buyer", "More than one order over time."),
    ("Past buyer / previous order", "Ordered before, nothing current."),
    ("Dormant / inactive opportunity", "Went quiet without a decision."),
    ("Not interested / lost / cancelled", "Explicitly declined or cancelled."),
    ("Future follow-up / next season", "Asked us to return at a later date."),
    ("Trade fair / referral / meeting lead", "Came from a fair, a referral or a meeting."),
    ("Potential buyer - verify", "Likely a buyer, but the mail is not conclusive."),
]
S += [table([["Stage", "What it means"]] + [list(s) for s in stages],
            widths=[62 * mm, 108 * mm])]

S += [PageBreak()]

# ------------------------------------------------------------- section 9 --
S += heading("RESULTS", "Where the database stands today")

S += [table([
    ["Measure", "Figure", "Note"],
    ["Messages analysed", "82,345", "Three mailboxes, Jan 2021 to Dec 2026"],
    ["Correspondents identified", "12,082", "Everyone who wrote or was copied in"],
    ["People who wrote to us", "720", "Sent at least one email"],
    ["Genuine buyers", "470", "Wrote to us, and judged a real buyer"],
    ["Companies", "1,414", "Distinct buyer organisations"],
    ["Supporting quotes stored", "72,381", "One per captured value"],
    ["Invented values rejected", "266", "Caught by the quote check"],
    ["Non-people removed", "1,258", "Robots, bulk mail, service domains"],
    ["Processing cost to date", "$8.16", "Approximately Rs. 700"],
], widths=[58 * mm, 26 * mm, 86 * mm])]

S += [Spacer(1, 10), Paragraph("Quality of the captured detail", H2)]
S += [Paragraph(
    "How complete a record is depends almost entirely on how much the person wrote. Someone who "
    "sent one email with a signature gives up nearly as much as a regular correspondent; "
    "someone who was only ever copied in gives up almost nothing, because there is nothing "
    "there to read.", BODY)]

S += [table([
    ["Correspondent", "People", "Name", "Job title", "Phone", "Company"],
    ["Wrote more than once", "490", "62%", "28%", "41%", "69%"],
    ["Wrote once", "295", "61%", "20%", "33%", "62%"],
    ["Only ever copied in", "11,297", "2%", "1%", "1%", "17%"],
], widths=[48 * mm, 24 * mm, 24 * mm, 26 * mm, 22 * mm, 26 * mm])]

S += [Spacer(1, 7), Paragraph(
    "For comparison, the previous system captured a name for 14% of contacts and a phone number "
    "for 2%, across the board.", SMALL)]

S += [Spacer(1, 10), Paragraph("Verification against known buyers", H2)]
S += [Paragraph(
    "Ten buyers known to be genuine were used as an independent test. Seven of them have mail "
    "in the three mailboxes processed so far, and <b>all seven were found</b>, most with full "
    "contact details - name, job title, phone number and company. The remaining three have no "
    "mail in these three mailboxes at all and are expected in the mailboxes not yet processed.",
    BODY)]
S += [Paragraph(
    "Under the previous system, four of the ten were found, and none of the four had usable "
    "contact details.", BODY)]

S += [PageBreak()]

# ------------------------------------------------------------ section 10 --
S += heading("SCOPE AND LIMITS", "What this does not do")

S += [Paragraph(
    "Stated plainly, so the output is read with the right expectations.", BODY)]

S += [table([
    ["It reads mail, not minds",
     "A fact never written down in an email cannot be captured. A buyer whose phone number only "
     "ever appeared on a WhatsApp call will have no phone number here."],
    ["Attachments are not opened",
     "Price lists, purchase orders and specification sheets sent as PDF or Excel are not yet "
     "read. What the covering email says about them is captured; what is inside the file is not."],
    ["Spam and Trash are not searched",
     "Only the main mailbox is read. A genuine enquiry that was filtered into spam will be "
     "missed."],
    ["Mailboxes must be connected",
     "Three of the company mailboxes are processed. Others require their mail account to be "
     "connected before they can be read, and one has an expired connection that needs renewing."],
    ["Judgement is recorded, not hidden",
     "Where the system is unsure it says so, by marking the record &quot;potential buyer - "
     "verify&quot; rather than quietly deciding. These are worth a human glance, though none of "
     "them block the database from being used."],
], widths=[48 * mm, 122 * mm], head=False)]

S += [Spacer(1, 12), Paragraph("Privacy and handling", H2)]
S += [Paragraph(
    "Mailbox access is read-only throughout; no message is sent, altered, moved or marked as "
    "read. The full text of the mail is stored privately and is <b>not</b> exposed to the "
    "application interface - only the extracted buyer details and their supporting quotes are. "
    "Access to the buyer database requires a company account; it is not reachable without one. "
    "Where a buyer has asked in writing not to be contacted, that instruction is recorded "
    "against them and treated as absolute by the mailing tools.", BODY)]

S += [Spacer(1, 14), rule(), Spacer(1, 7)]
S += [Paragraph(
    "Each additional mailbox is processed the same way and adds to the same database. A buyer "
    "appearing in two mailboxes remains one record, with the evidence from both.", SMALL)]


doc = BaseDocTemplate(
    OUT, pagesize=A4,
    leftMargin=20 * mm, rightMargin=20 * mm,
    topMargin=20 * mm, bottomMargin=20 * mm,
    title="COTONEX - How we find your buyers",
    author="COTONEX",
    subject="Buyer extraction from company mailboxes: process, classification and captured fields",
)
frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="main")
doc.addPageTemplates([
    PageTemplate(id="cover", frames=[frame], onPage=on_cover),
    PageTemplate(id="body", frames=[frame], onPage=on_page),
])
doc.build(S)
print("wrote", OUT)
