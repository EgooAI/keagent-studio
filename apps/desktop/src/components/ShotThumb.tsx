import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { factoryRequest } from "./factoryClient";
import { thumbnailURL, usePreviewPlayback } from "./MediaPreview";

type Props = { propertyId: string; id: string; url?: string; alt?: string };
function ShotPreview({ propertyId, id, url, alt = "" }: Props) {
  const [useDirect, setUseDirect] = useState(true);
  const [retried, setRetried] = useState(false);
  const direct = useDirect && thumbnailURL(url);
  const query = useQuery({
    queryKey: ["factory-shot-preview", propertyId, id],
    queryFn: () =>
      factoryRequest<{ url: string }>("shot-preview", {
        propertyId,
        shotId: id,
      }),
    enabled: !direct,
    staleTime: Infinity,
    retry: 1,
    retryDelay: 250,
  });
  const preview = usePreviewPlayback("shot", direct || query.data?.url, id);
  const retry = () => {
    setUseDirect(false);
    preview.retry();
    if (!direct) void query.refetch();
  };
  const queryFailed = !direct && query.isError && !query.isFetching;
  if (queryFailed || preview.message)
    return (
      <span
        className="shot-thumb-placeholder media-preview-feedback"
        role="status"
      >
        <span>
          {preview.message ||
            (/登录/.test(query.error?.message ?? "")
              ? "请重新登录后预览"
              : "取景失败，请检查机位原图")}
        </span>
        <button type="button" onClick={retry}>
          重试此镜
        </button>
      </span>
    );
  if (!preview.url || (!direct && query.isFetching && retried))
    return <span className="shot-thumb-placeholder">取景中…</span>;
  return (
    <img
      key={preview.attempt}
      src={preview.url}
      alt={alt}
      onError={() => {
        if (direct) setUseDirect(false);
        else if (!retried) {
          setRetried(true);
          retry();
        } else void preview.failed();
      }}
    />
  );
}

export function ShotThumb(props: Props) {
  return (
    <ShotPreview
      key={[props.propertyId, props.id, props.url].join("/")}
      {...props}
    />
  );
}
