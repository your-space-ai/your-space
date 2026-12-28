// The Google sign-in on the Knowledge page (journey 014). The owner saves their own Google client's
// ID and secret, signs in, and sees which Google account is connected. One sign-in serves every
// knowledge base.
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { api, errorMessage } from "../apps-api.ts";
import { MoreDetail } from "./MoreDetail.tsx";

interface GoogleStatus {
  redirectUri: string;
  clientId: string | null;
  state: "not_set_up" | "signed_out" | "connected" | "unreadable";
  account: { email: string; name: string | null } | null;
}

export const googleQuery = queryOptions({
  queryKey: ["google-drive"],
  queryFn: () => api<GoogleStatus>("GET", "/api/google-drive"),
  retry: false,
  // The sign-in finishes in another window, so the page looks again when the owner comes back to it.
  refetchOnWindowFocus: true,
});

/** What the end of a sign-in started in a browser says. The server sends the same words to the Mac app's browser. */
const OUTCOME: Record<string, string> = {
  connected: "Google Drive is connected.",
  expired: "This sign-in has expired or was already used. Start it again.",
  denied: "Google Drive wasn't connected, because access wasn't allowed on Google's page.",
  refused: "Google refused the sign-in. Check the client ID and secret, then start again.",
  workers_unavailable: "Your Space could not stop the sync workers. Your previous Google connection is still in place. Start a fresh sign-in when the runtime is available.",
  no_drive: "Google Drive wasn't connected, because access to Drive wasn't ticked on Google's page.",
  no_account: "Google signed you in, but Drive didn't answer. Check that the Google Drive API is enabled in your Google project, then sign in again.",
  unreadable: "Your Space can't read the saved client secret. Save the client ID and secret again.",
};

/** Whether this page runs in the Mac app, whose window can't show Google's sign-in page. The app adds this word to its browser's name. */
const IN_MAC_APP = /\bYourSpaceDesktop\b/.test(navigator.userAgent);

/**
 * Opens Google's sign-in page in a new window. A browser only lets a page open a window while it
 * handles a click, so the window is opened empty first and sent to Google once the server has
 * answered with the link. The Mac app opens the link in the system browser by itself.
 */
async function openSignIn(): Promise<void> {
  const opened = IN_MAC_APP ? null : window.open("", "_blank");
  try {
    const { url } = await api<{ url: string }>("POST", "/api/google-drive/authorize", IN_MAC_APP ? { native: true } : {});
    if (opened) opened.location.replace(url);
    else if (IN_MAC_APP) window.open(url, "_blank");
    // A browser that blocked the new window signs in here instead, and comes back to this page.
    else window.location.assign(url);
  } catch (error) {
    opened?.close();
    throw error;
  }
}

export function GoogleDriveConnection() {
  const queryClient = useQueryClient();
  const google = useQuery(googleQuery);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [editing, setEditing] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["google-drive"] });
  // The sign-in finishes in another window while this page stays visible, so the page looks again
  // when its window gets the focus back. The query library looks again only when the page was hidden.
  useEffect(() => {
    const onFocus = () => void queryClient.invalidateQueries({ queryKey: ["google-drive"] });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [queryClient]);
  // A sign-in started in a browser ends on this page, with how it went in the address. It is read
  // once and taken out of the address, so it isn't shown again after a reload or a later change.
  const [outcome, setOutcome] = useState<string | undefined>(() => {
    const key = new URLSearchParams(window.location.search).get("google") ?? "";
    return Object.hasOwn(OUTCOME, key) ? OUTCOME[key] : undefined;
  });
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("google")) return;
    url.searchParams.delete("google");
    window.history.replaceState(window.history.state, "", url);
  }, []);
  const clearOutcome = () => setOutcome(undefined);
  const save = useMutation({
    onMutate: clearOutcome,
    mutationFn: () => api("PUT", "/api/google-drive", { clientId: clientId.trim(), clientSecret: clientSecret.trim() }),
    onSuccess: async () => {
      // The secret leaves the page as soon as it is saved.
      setClientSecret("");
      setEditing(false);
      await refresh();
    },
  });
  const signIn = useMutation({ mutationFn: openSignIn, onMutate: clearOutcome });
  const forget = useMutation({ mutationFn: () => api("DELETE", "/api/google-drive", {}), onMutate: clearOutcome, onSuccess: refresh });
  const status = google.data;
  const showForm = status ? status.state === "not_set_up" || status.state === "unreadable" || editing : false;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <section className="card" aria-labelledby="google-drive-heading" data-google-state={status?.state}>
      <h2 id="google-drive-heading">Google Drive</h2>
      <p className="muted">
        Sign in to Google so that a knowledge base can stay in sync with a folder in your Drive.{" "}
        <MoreDetail label="About the Google sign-in">
          Your Space signs in with a Google client that you create in your own Google account, so no one else is between you and Google. One
          sign-in serves all your knowledge bases. The guide "Sync knowledge bases with Google Drive" walks through it.
        </MoreDetail>
      </p>
      {outcome ? (
        <p className={outcome === OUTCOME.connected ? "notice" : "notice error"} role="status">
          {outcome}
        </p>
      ) : null}
      {google.isError ? (
        <p className="notice error" role="alert">
          {errorMessage(google.error)}
        </p>
      ) : null}
      {status?.state === "connected" ? (
        <p data-google-account>
          Connected as <strong>{status.account ? (status.account.name ? `${status.account.name} (${status.account.email})` : status.account.email) : "a Google account"}</strong>.
        </p>
      ) : null}
      {status?.state === "signed_out" && !editing ? <p>Your Google client is saved. Sign in to connect your Drive.</p> : null}
      {status?.state === "unreadable" ? (
        <p className="notice error" role="status">
          {OUTCOME.unreadable}
        </p>
      ) : null}
      {showForm && status ? (
        <form onSubmit={onSubmit}>
          <p>
            In your Google client, add this address as an authorized redirect URI. <code data-google-redirect>{status.redirectUri}</code>
          </p>
          <label>
            Client ID
            <input value={clientId} required autoComplete="off" spellCheck={false} disabled={save.isPending} onChange={(event) => setClientId(event.target.value)} />
          </label>
          <label>
            Client secret
            <small>Your Space keeps it encrypted and never shows it again.</small>
            <input type="password" value={clientSecret} required autoComplete="off" disabled={save.isPending} onChange={(event) => setClientSecret(event.target.value)} />
          </label>
          {save.isError ? (
            <p className="notice error" role="alert">
              {errorMessage(save.error)}
            </p>
          ) : null}
          <div className="actions">
            <button type="submit" disabled={!clientId.trim() || !clientSecret.trim() || save.isPending}>
              Save client
            </button>
            {editing ? (
              <button type="button" className="secondary" onClick={() => setEditing(false)}>
                Cancel
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
      {status && status.state !== "not_set_up" && !editing ? (
        <div className="actions">
          {status.state !== "unreadable" && (
            <>
              <button type="button" onClick={() => signIn.mutate()} disabled={signIn.isPending}>
                {status.state === "connected" ? "Sign in again" : "Sign in with Google"}
              </button>
              <button type="button" className="secondary" onClick={() => setEditing(true)}>
                Change client
              </button>
            </>
          )}
          <button type="button" className="secondary danger-outline" onClick={() => forget.mutate()} disabled={forget.isPending}>
            Forget this sign-in
          </button>
        </div>
      ) : null}
      {signIn.isSuccess && status?.state !== "connected" ? <p className="muted small">Finish signing in in the window that opened, then come back here.</p> : null}
      {signIn.isError || forget.isError ? (
        <p className="notice error" role="alert">
          {errorMessage(signIn.error ?? forget.error)}
        </p>
      ) : null}
    </section>
  );
}
