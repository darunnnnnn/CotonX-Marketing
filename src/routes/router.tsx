import { createBrowserRouter, Navigate } from "react-router";
import { AppShell } from "../components/layout/AppShell";
import { Dashboard } from "./dashboard/Dashboard";
import { BuyerDatabase } from "./buyers/BuyerDatabase";
import { BuyerProfile } from "./buyers/BuyerProfile";
import { LegacyBuyerMail } from "./buyers/LegacyBuyerMail";
import { Segments } from "./segments/Segments";
import { EmailSync } from "./sources/EmailSync";
import { Apollo } from "./sources/Apollo";
import { Imports } from "./sources/Imports";
import { Ingest } from "./sources/Ingest";
import { Broadcasts } from "./broadcasts/Broadcasts";
import { BroadcastBuilder } from "./broadcasts/BroadcastBuilder";
import { BroadcastReport } from "./broadcasts/BroadcastReport";
import { Campaigns } from "./campaigns/Campaigns";
import { CampaignEditor } from "./campaigns/CampaignEditor";
import { CampaignDetail } from "./campaigns/CampaignDetail";
import { Templates } from "./campaigns/Templates";
import { Approvals } from "./campaigns/Approvals";
import { Calls } from "./calls/Calls";
import { CallBuilder } from "./calls/CallBuilder";
import { CallReport } from "./calls/CallReport";
import { CallDashboard } from "./calls/CallDashboard";
import { Schedule } from "./schedule/Schedule";
import { Activity } from "./activity/Activity";
import { Channels } from "./channels/Channels";
import { Settings } from "./settings/Settings";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <AppShell />,
    children: [
      { index: true, element: <Dashboard /> },

      { path: "buyers/database", element: <BuyerDatabase /> },
      { path: "buyers/:buyerId", element: <BuyerProfile /> },
      { path: "buyers/:buyerId/mail", element: <LegacyBuyerMail /> },

      /* The old buyer screens -- Lookup, Companies, Contacts, Discovery,
         Mailboxes, Review Queue and Export -- were seven views onto the
         previous project, built around a score and a human approving each
         sender. They are gone, replaced by the one page above. Their URLs
         are kept pointing at it rather than deleted outright: they are in
         browser histories and bookmarks, and a 404 tells the reader nothing
         about where the data went. */
      { path: "buyers", element: <Navigate to="/buyers/database" replace /> },
      { path: "buyers/lookup", element: <Navigate to="/buyers/database" replace /> },
      { path: "buyers/companies", element: <Navigate to="/buyers/database" replace /> },
      { path: "buyers/contacts", element: <Navigate to="/buyers/database" replace /> },
      { path: "buyers/discovery", element: <Navigate to="/buyers/database" replace /> },
      { path: "buyers/mailboxes", element: <Navigate to="/buyers/database" replace /> },
      { path: "buyers/review", element: <Navigate to="/buyers/database" replace /> },
      { path: "buyers/export", element: <Navigate to="/buyers/database" replace /> },

      { path: "segments", element: <Segments /> },

      { path: "sources/email", element: <EmailSync /> },
      { path: "sources/apollo", element: <Apollo /> },
      { path: "sources/imports", element: <Imports /> },
      { path: "sources/ingest", element: <Ingest /> },

      { path: "broadcasts", element: <Broadcasts /> },
      { path: "broadcasts/new", element: <BroadcastBuilder /> },
      { path: "broadcasts/:id", element: <BroadcastReport /> },
      { path: "broadcasts/:id/edit", element: <BroadcastBuilder /> },

      { path: "campaigns", element: <Campaigns /> },
      { path: "campaigns/new", element: <CampaignEditor /> },
      { path: "campaigns/templates", element: <Templates /> },
      { path: "campaigns/approvals", element: <Approvals /> },
      { path: "campaigns/:id", element: <CampaignDetail /> },
      { path: "campaigns/:id/edit", element: <CampaignEditor /> },

      { path: "calls", element: <Calls /> },
      { path: "calls/new", element: <CallBuilder /> },
      { path: "calls/dashboard", element: <CallDashboard /> },
      { path: "calls/:id", element: <CallReport /> },

      { path: "schedule", element: <Schedule /> },
      { path: "activity", element: <Activity /> },
      { path: "channels", element: <Channels /> },

      { path: "settings", element: <Settings /> },
    ],
  },
]);
