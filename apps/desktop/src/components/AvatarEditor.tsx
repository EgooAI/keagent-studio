import { useRef, useState } from "react";
import { Alert, App, Avatar, Button, Modal, Space } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { demoApi } from "@keagent/api-client";

async function prepareAvatar(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("请选择 JPG、PNG 或 WebP 图片");
  }
  if (file.size > 5 * 1024 * 1024)
    throw new Error("请选择小于等于 5 MB 的图片");
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("图片无法读取，请重新选择");
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("图片预览失败，请重试");
    const size = Math.min(image.width, image.height);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 192, 192);
    ctx.drawImage(
      image,
      (image.width - size) / 2,
      (image.height - size) / 2,
      size,
      size,
      0,
      0,
      192,
      192,
    );
    return canvas.toDataURL("image/jpeg", 0.86);
  } finally {
    image.close();
  }
}

export function AvatarEditor({
  name,
  avatar,
}: {
  name: string;
  avatar?: string;
}) {
  const client = useQueryClient();
  const { message } = App.useApp();
  const input = useRef<HTMLInputElement>(null);
  const selection = useRef(0);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function select(file: File) {
    const version = ++selection.current;
    setDraft("");
    setError("");
    try {
      const preview = await prepareAvatar(file);
      if (selection.current === version) setDraft(preview);
    } catch (e) {
      if (selection.current === version)
        setError(e instanceof Error ? e.message : "图片读取失败");
    }
  }
  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const profile = await demoApi.updateProfile({ avatar: draft });
      if (!profile.avatar) throw new Error("头像保存失败，请重试");
      await client.invalidateQueries({ queryKey: ["workspace"] });
      setOpen(false);
      void message.success("头像已更新");
    } catch (e) {
      setError(e instanceof Error ? e.message : "头像保存失败");
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <Button
        data-diag="ui.AvatarEditor.更换头像"
        onClick={() => {
          setError("");
          setDraft("");
          setOpen(true);
        }}
      >
        更换头像
      </Button>
      <Modal
        title="更换头像"
        open={open}
        okText="保存头像"
        cancelText="取消"
        onCancel={() => {
          if (!saving) {
            ++selection.current;
            setOpen(false);
          }
        }}
        onOk={() => void save()}
        confirmLoading={saving}
        okButtonProps={{ disabled: !draft }}
        cancelButtonProps={{ disabled: saving }}
      >
        <Space orientation="vertical">
          <Avatar size={96} src={draft || avatar} alt="头像预览">
            {Array.from(name)[0] || "我"}
          </Avatar>
          <Button
            data-diag="ui.AvatarEditor.选择图片"
            disabled={saving}
            onClick={() => input.current?.click()}
          >
            选择图片
          </Button>
          <input
            ref={input}
            type="file"
            aria-label="头像图片"
            hidden
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void select(file);
            }}
          />
          <small>支持 JPG、PNG、WebP，最大 5 MB。头像将居中裁切。</small>
          {error && <Alert type="error" showIcon title={error} />}
        </Space>
      </Modal>
    </>
  );
}
