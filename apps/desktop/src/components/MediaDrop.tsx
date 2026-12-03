import { useState, type ReactNode } from "react";
import { App } from "antd";
import { request } from "./panoramaClient";

export async function importMedia<T>(
  method: string,
  files?: File[],
  input?: unknown,
): Promise<T> {
  if (!files) return request<T>(method, input);
  if (!window.desktop?.importMedia) throw Error("请使用桌面客户端拖入文件");
  return (await window.desktop.importMedia(
    "panorama." + method,
    files,
    input,
  )) as T;
}
export function MediaDrop({
  children,
  onFiles,
  multiple = false,
  disabled = false,
  label,
}: {
  children: ReactNode;
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  disabled?: boolean;
  label: string;
}) {
  const { message } = App.useApp();
  const [over, setOver] = useState(false);
  return (
    <div
      className={"media-drop" + (over ? " is-over" : "")}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
        setOver(!disabled);
      }}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (disabled) return;
        const files = Array.from(event.dataTransfer.files);
        if (!files.length || (!multiple && files.length !== 1)) {
          void message.warning("请一次拖入一个文件");
          return;
        }
        onFiles(files);
      }}
    >
      {children}
      <small className="media-drop-hint">{label}</small>
    </div>
  );
}
