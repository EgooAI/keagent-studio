import { useState } from "react";
import { hasDesktopPush } from "../lib/desktopEvents";
import {
  Alert,
  App,
  Button,
  Empty,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tag,
} from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";

type Item = {
  kind: "property" | "film" | "music" | "opening";
  id: string;
  title: string;
  revision: number;
  bytes?: number;
  local?: boolean;
  pending?: boolean;
  uploading?: boolean;
  deleted?: boolean;
  recoverable?: boolean;
  error?: string;
};
type Library = { configured: boolean; items: Item[]; error?: string };
const names = {
  property: "房源素材",
  film: "成片",
  music: "背景音乐",
  opening: "开场视频",
};
const size = (bytes: number) => (bytes / 1048576).toFixed(1) + " MB";
function call<T>(op: string, item?: Item) {
  return window.desktop!.request(
    "library." + op,
    item ? [{ kind: item.kind, id: item.id }] : [],
  ) as Promise<T>;
}
export function CloudLibrary() {
  const { message } = App.useApp(),
    client = useQueryClient();
  const list = useQuery({
    queryKey: ["personal-cloud-library"],
    queryFn: () => call<Library>("list"),
    refetchInterval: hasDesktopPush() ? false : 15000,
  });
  const cache = useQuery({
    queryKey: ["local-render-cache"],
    queryFn: () => call<{ total: number; bytes: number }>("cache-estimate"),
  });
  const [trash, setTrash] = useState(false),
    [busy, setBusy] = useState(""),
    [video, setVideo] = useState(""),
    [estimate, setEstimate] = useState<number>();
  async function action(op: string, item?: Item) {
    setBusy(op + (item?.id || ""));
    try {
      const r = await call<unknown>(op, item);
      if (op === "estimate") setEstimate(Number(r));
      else if (op === "download" && item?.kind === "film") setVideo(String(r));
      else if (op === "cache-clean")
        message.success(
          "已清理临时缓存 " + size((r as { bytes: number }).bytes),
        );
      else if (op === "evict") {
        setEstimate(undefined);
        message.success("已释放 " + size(Number(r)));
      }
      await Promise.all([list.refetch(), cache.refetch()]);
      if (op === "restore")
        await client.invalidateQueries({ queryKey: ["workspace"] });
      await client.invalidateQueries({
        queryKey: ["property-production-material"],
      });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy("");
    }
  }
  return (
    <section>
      <h2>个人云素材库</h2>
      {list.isError && <Alert type="error" title={list.error.message} />}
      {list.data && !list.data.configured && (
        <Alert
          type="info"
          title="当前暂未开启云端同步，您的房源素材和视频都保存在本机。"
        />
      )}
      {list.data?.error && <Alert type="warning" title={list.data.error} />}
      <Space wrap style={{ margin: "16px 0" }}>
        <Button onClick={() => setTrash(!trash)}>
          {trash ? "返回素材库" : "回收站"}
        </Button>
        <Button
          data-diag="ui.CloudLibrary.立即同步"
          loading={busy === "sync"}
          disabled={!list.data?.configured || !!busy}
          onClick={() => action("sync")}
        >
          立即同步
        </Button>
        <Button
          data-diag="ui.CloudLibrary.释放本机空间"
          disabled={!list.data?.configured || !!busy}
          onClick={() => action("estimate")}
        >
          释放本机空间
        </Button>
        <Button
          disabled={!!busy || !cache.data?.bytes}
          onClick={() => action("cache-clean")}
        >
          清理临时缓存
        </Button>
        <span>
          制作临时文件 {cache.data ? size(cache.data.total) : "统计中…"}
        </span>
      </Space>
      <Table<Item>
        size="small"
        rowKey={(i) => i.kind + ":" + i.id}
        tableLayout="fixed"
        scroll={{ x: 560 }}
        loading={list.isLoading}
        pagination={{ pageSize: 10 }}
        dataSource={list.data?.items.filter((i) =>
          trash ? i.deleted && i.recoverable : !i.deleted,
        )}
        locale={{
          emptyText: <Empty description={trash ? "回收站为空" : "暂无素材"} />,
        }}
        columns={[
          {
            title: "名称",
            ellipsis: true,
            render: (_, i) => (
              <div title={i.title}>
                <strong>{i.title}</strong>
                <br />
                {names[i.kind]}
              </div>
            ),
          },
          {
            title: "状态",
            width: 108,
            render: (_, i) => (
              <>
                <Tag color={i.error ? "error" : undefined}>
                  {i.deleted
                    ? "回收站"
                    : i.uploading
                      ? "上传中"
                      : i.error
                        ? "同步失败"
                        : i.revision && !i.pending
                          ? "已同步"
                          : "等待上传"}
                </Tag>
                {i.error && <div>{i.error}</div>}
              </>
            ),
          },
          {
            title: "大小",
            width: 84,
            render: (_, i) => (i.bytes ? size(i.bytes) : "—"),
          },
          {
            title: "操作",
            width: 176,
            fixed: "right",
            render: (_, i) =>
              i.deleted ? (
                <Button
                  data-diag="ui.CloudLibrary.恢复"
                  disabled={!!busy}
                  onClick={() => action("restore", i)}
                >
                  恢复
                </Button>
              ) : i.revision > 0 ? (
                <Space wrap>
                  <Button
                    disabled={!!busy}
                    size="small"
                    onClick={() => action("download", i)}
                  >
                    {i.kind === "film" ? "预览" : "取回本机"}
                  </Button>
                  {i.kind === "film" && (
                    <Button
                      data-diag="ui.CloudLibrary.导出"
                      size="small"
                      disabled={!!busy}
                      onClick={() => action("export", i)}
                    >
                      导出
                    </Button>
                  )}
                  <Popconfirm
                    title="从账号素材库删除？"
                    description="其他电脑也会同步移除，7 天内可从回收站恢复。"
                    onConfirm={() => action("delete", i)}
                  >
                    <Button size="small" danger disabled={!!busy}>
                      删除
                    </Button>
                  </Popconfirm>
                </Space>
              ) : null,
          },
        ]}
      />
      <Modal
        open={estimate !== undefined}
        title="释放本机空间"
        onCancel={() => setEstimate(undefined)}
        onOk={() => action("evict")}
        okText="释放空间"
        okButtonProps={{ disabled: !estimate, loading: busy === "evict" }}
      >
        <p>
          可释放 {size(estimate || 0)}
          ，包括可清理的渲染缓存。已备份的素材可从云端重新下载。
        </p>
      </Modal>
      <Modal
        open={!!video}
        title="成片预览"
        width={760}
        footer={null}
        onCancel={() => setVideo("")}
      >
        {video && <video src={video} controls style={{ width: "100%" }} />}
      </Modal>
    </section>
  );
}
