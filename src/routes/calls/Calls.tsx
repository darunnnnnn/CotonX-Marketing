import { useEffect, useState } from "react";
import { Link } from "react-router";
import { BarChart3, PhoneCall, Plus } from "lucide-react";
import { Badge } from "../../components/ui/Badge";
import { Card } from "../../components/ui/Card";
import { EmptyState } from "../../components/ui/EmptyState";
import { listCampaigns, tablesMissing } from "../../lib/voice/store";
import type { CallCampaign } from "../../lib/voice/types";
import { CAMPAIGN_TONE } from "./tone";
import { SetupNotice } from "./SetupNotice";
import "../../styles/table.css";
import "../../components/ui/button.css";
import "./calls.css";

export function Calls() {
  const [campaigns, setCampaigns] = useState<CallCampaign[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    listCampaigns()
      .then(setCampaigns)
      .catch((problem: Error) =>
        setError(
          tablesMissing(problem.message)
            ? "The call tables are not in the database yet. Run npm run db:push."
            : problem.message,
        ),
      );
  }, []);

  return (
    <div className="page">
      <div className="calls-head">
        <p className="page__lead">
          An AI voice agent rings the people you choose, has the conversation, and brings back what they said.
        </p>
        <div className="calls-actions">
          <Link to="/calls/dashboard" className="btn btn--ghost">
            <BarChart3 size={16} aria-hidden /> Dashboard
          </Link>
          <Link to="/calls/new" className="btn btn--primary">
            <Plus size={16} aria-hidden /> New calls
          </Link>
        </div>
      </div>

      <SetupNotice />
      {error && <p className="notice notice--stop">{error}</p>}

      <Card title="Call campaigns" flushBody>
        {!campaigns?.length ? (
          <EmptyState icon={PhoneCall} title={campaigns || error ? "No calls yet" : "Loading…"} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>About</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((campaign) => (
                  <tr key={campaign.id}>
                    <td className="table__primary">
                      <Link to={`/calls/${campaign.id}`}>{campaign.name}</Link>
                    </td>
                    <td>{campaign.purpose}</td>
                    <td>
                      <Badge tone={CAMPAIGN_TONE[campaign.status]} dot>
                        {campaign.status}
                      </Badge>
                      {campaign.simulated && <Badge tone="amber">simulated</Badge>}
                    </td>
                    <td>{new Date(campaign.created_at).toLocaleDateString("en-GB")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
