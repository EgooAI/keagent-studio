import { App, Space } from "antd";
import { IncidentUpload } from "./DiagnosticUpload";
import { importMedia } from "./MediaDrop";
import type { FactoryOpeningClip } from "./factoryClient";

export function useOpeningImport() {
  const { modal } = App.useApp();
  async function importClip(
    files?: File[],
    input?: { saveToLibrary?: boolean; seconds?: number },
  ) {
    const operationId = crypto.randomUUID();
    try {
      return await importMedia<FactoryOpeningClip | null>("opening-clip-import", files, {
        ...input,
        operationId,
      });
    } catch (error) {
      modal.error({
        title: "开场视频处理失败",
        content: (
          <Space orientation="vertical">
            <span>
              {error instanceof Error ? error.message : "开场视频无法处理"}
            </span>
            <IncidentUpload operationId={operationId} />
          </Space>
        ),
      });
      return null;
    }
  }
  return { importClip };
}
