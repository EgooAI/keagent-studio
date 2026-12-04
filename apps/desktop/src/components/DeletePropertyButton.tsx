import { recordAction } from "../lib/operationLog";
import { useState } from "react";
import { App, Button, Modal } from "antd";
import { Trash2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { demoApi } from "@keagent/api-client";
import type { Property } from "@keagent/shared-types";

export function DeletePropertyButton({
  property,
  compact = false,
  iconOnly = false,
  onDeleted,
}: {
  property: Property;
  compact?: boolean;
  iconOnly?: boolean;
  onDeleted?: () => void;
}) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  async function remove() {
    setDeleting(true);
    try {
      await demoApi.deleteProperty(property.id);
      setOpen(false);
      onDeleted?.();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["workspace"] }),
        queryClient.invalidateQueries({ queryKey: ["factory-properties"] }),
      ]);
      void message.success("房源已删除");
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "删除房源失败，请重试",
      );
    } finally {
      setDeleting(false);
    }
  }
  return (
    <>
      <Button
        danger={!iconOnly}
        type={compact ? "text" : "default"}
        size={compact ? "small" : "middle"}
        icon={<Trash2 size={16} aria-hidden="true" />}
        aria-label={iconOnly ? "删除房源" : undefined}
        title={iconOnly ? "删除房源" : undefined}
        onClick={() => setOpen(true)}
      >
        {iconOnly ? null : "删除房源"}
      </Button>
      <Modal
        title="删除房源？"
        open={open}
        okText="确认删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ disabled: deleting }}
        confirmLoading={deleting}
        onOk={remove}
        onCancel={() => {
          if (!deleting) {
            recordAction("property_delete_cancel");
            setOpen(false);
          }
        }}
      >
        <p>
          {property.title}（房源号 {property.propertyNumber}）
        </p>
        <p>
          房源档案将从账号移除。如果已有云端素材包，可在存储管理的回收站中于 7
          天内一并恢复。已有成片和历史任务保留。
        </p>
      </Modal>
    </>
  );
}
