import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { callingStatus } from "../../lib/voice/store";

/** Says what is still missing, so a simulation is never mistaken for calls. */
export function SetupNotice() {
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    callingStatus()
      .then(({ missing }) => {
        if (missing.length) {
          setMessage(
            `No real calls yet: ${missing.join(", ")} not set. Starting a campaign only simulates it. See docs/voice-setup.md.`,
          );
        }
      })
      .catch((problem: Error) => setMessage(`${problem.message} See docs/voice-setup.md.`));
  }, []);

  if (!message) return null;
  return (
    <p className="notice notice--warn">
      <TriangleAlert size={16} aria-hidden />
      <span>{message}</span>
    </p>
  );
}
