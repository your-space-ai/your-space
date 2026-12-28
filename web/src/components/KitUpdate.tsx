import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage, type AppDetail, type KitUpdateCheck, type UpdateLine } from "../apps-api.ts";
import { MoreDetail } from "./MoreDetail.tsx";

function ReviewLines({ title, lines }: { title: string; lines: UpdateLine[] }) {
  if (!lines.length) return null;
  return <>
    <h4>{title}</h4>
    <ul>{lines.map((line, i) => <li key={i}>
      {line.text}{" "}
      {line.detail || line.links ? <MoreDetail label={`Details for ${line.detail ?? line.text}`}>
        {line.detail}
        {line.links?.map((link, index) => <span key={link}>{index ? " → " : ""}<a href={link} target="_blank" rel="noreferrer">{index ? "New kit commit" : "Installed kit commit"} {link.split("/blob/")[1]?.slice(0, 12)}</a></span>)}
      </MoreDetail> : null}
      {line.setting ? <label>{line.setting.name}<input disabled type={line.setting.secret ? "password" : "text"} /></label> : null}
    </li>)}</ul>
  </>;
}

export function KitUpdate({ detail }: { detail: AppDetail }) {
  const client = useQueryClient();
  const path = `/api/apps/${detail.name}/update`;
  const check = useMutation({
    mutationFn: (onlyIfDue: boolean) => api<KitUpdateCheck>("POST", `${path}/check`, { onlyIfDue }),
    onSuccess: (result) => {
      client.setQueryData<AppDetail>(["apps", detail.name], (old) => old && { ...old, updateCheck: result });
      void client.invalidateQueries({ queryKey: ["apps"], exact: true });
    },
  });
  const { mutate } = check;
  useEffect(() => { mutate(true); }, [path, mutate]);
  const preview = useMutation({
    mutationFn: (commit: string) => api<{ needsOk: UpdateLine[]; changes: UpdateLine[]; problems: string[]; commit: string }>("POST", `${path}/preview`, { commit }),
  });
  const result = detail.updateCheck;
  const review = preview.data?.commit === result?.commit ? preview.data : null;
  return <div>
    {result?.commit ? <p><strong>Update available</strong></p> : result && !result.error ? <p>Up to date with its kit.</p> : null}
    {result?.error ? <p role="alert">The update check failed. {result.error}</p> : null}
    <div className="actions">
      <button disabled={check.isPending} onClick={() => { preview.reset(); mutate(false); }}>Check for update</button>
      {result?.commit ? <button disabled={preview.isPending} onClick={() => preview.mutate(result.commit!)}>See what changes</button> : null}
    </div>
    {check.isError || preview.isError ? <p role="alert">{errorMessage(check.error ?? preview.error)}</p> : null}
    {review ? <div>
      {review.problems.map((problem, i) => <p role="alert" key={i}>{problem}</p>)}
      <ReviewLines title="Needs your OK" lines={review.needsOk} />
      <ReviewLines title="What changes" lines={review.changes} />
      <h4>What stays</h4>
      <p>Your data, your settings, the hosts you approved, your agents’ access and the app’s address stay as they are.</p>
      <h4>While it updates, and if it fails</h4>
      <p>Allow about a minute for a restart, plus time to copy the app’s data and finish any migrations. If startup fails, restoring the copy discards changes the new version made to that data. Changes the app sent elsewhere cannot be undone.</p>
      <p>You can review this update. Applying it is not available yet.</p>
    </div> : null}
  </div>;
}
