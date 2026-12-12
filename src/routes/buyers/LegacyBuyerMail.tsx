import { Navigate, useParams, useSearchParams } from "react-router";

/* /buyers/:id/mail was the mail page's address for a day before it became a
   tab of the buyer page. Kept so a link already pasted somewhere still lands
   on the same conversation. */
export function LegacyBuyerMail() {
  const { buyerId = "" } = useParams();
  const [params] = useSearchParams();
  const thread = params.get("thread");
  const query = new URLSearchParams({ tab: "mail", ...(thread ? { thread } : {}) });
  return <Navigate to={`/buyers/${buyerId}?${query}`} replace />;
}
