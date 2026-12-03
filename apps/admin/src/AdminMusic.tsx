import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  AutoComplete,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Upload,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { Music2, Plus, RefreshCw, UploadCloud } from "lucide-react";
import { serviceRequest } from "@keagent/api-client";
import { prepareMusicFile } from "./musicUpload";

interface Fields {
  name: string;
  style: string;
  scene: string;
  license: string;
  authorized?: boolean;
}
interface Track extends Fields {
  id: string;
  duration: number;
  bytes: number;
  original: boolean;
  published: boolean;
  revision: number;
}
const time = (seconds: number) =>
  Math.floor(seconds / 60) +
  ":" +
  String(Math.floor(seconds % 60)).padStart(2, "0");
function MusicPlayer({ track }: { track: Track }) {
  const [url, setUrl] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true,
      objectUrl = "";
    setUrl("");
    setError("");
    serviceRequest<Blob>("/v1/music/file/" + track.id, undefined, "GET", "blob")
      .then((blob) => {
        if (live) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      })
      .catch((e) => {
        if (live) setError(e.message || "试听失败");
      });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [track.id]);
  return error ? (
    <span role="status">{error}</span>
  ) : url ? (
    <audio
      aria-label={"试听 " + track.name}
      controls
      autoPlay
      src={url}
      style={{ maxWidth: "100%", width: 240 }}
    />
  ) : (
    <span role="status">正在读取音频…</span>
  );
}
export default function AdminMusic() {
  const { message } = App.useApp();
  const [form] = Form.useForm<Fields>();
  const list = useQuery({
    queryKey: ["admin", "public-music"],
    queryFn: () => serviceRequest<Track[]>("/v1/admin/music"),
  });
  const [editing, setEditing] = useState<Track | "new" | null>(null),
    [file, setFile] = useState<File | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [playing, setPlaying] = useState(""),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState("all");
  const changing = useRef(false);
  const styles = [...new Set(list.data?.map((t) => t.style))].map((value) => ({
      value,
    })),
    scenes = [...new Set(list.data?.map((t) => t.scene))].map((value) => ({
      value,
    }));
  const show = (row: Track | "new") => {
    form.resetFields();
    if (row !== "new") form.setFieldsValue(row);
    setFile(null);
    setError("");
    setEditing(row);
  };
  const save = async (values: Fields) => {
    if (!editing || changing.current) return;
    setError("");
    if (editing === "new" && !file) {
      setError("请选择要上传的音乐文件");
      return;
    }
    changing.current = true;
    setBusy(true);
    try {
      if (editing === "new" && file) {
        const normalized = await prepareMusicFile(file);
        const body = new FormData();
        for (const key of ["name", "style", "scene", "license"] as const)
          body.set(key, values[key].trim());
        body.set("authorized", String(!!values.authorized));
        body.set("audio", normalized);
        const reply = await serviceRequest<{
          duplicate: boolean;
          published: boolean;
        }>("/v1/admin/music/upload", body);
        if (reply.duplicate)
          void message.info(
            "这首音乐已在曲库中，目前" +
              (reply.published ? "已上架" : "已下架"),
          );
        else void message.success("音乐已上架");
      } else if (editing !== "new") {
        await serviceRequest("/v1/admin/music/update", {
          ...values,
          id: editing.id,
          revision: editing.revision,
          published: editing.published,
        });
        void message.success("曲目信息已保存");
      }
      setEditing(null);
      await list.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败，请重试");
      void list.refetch();
    } finally {
      changing.current = false;
      setBusy(false);
    }
  };
  const toggle = async (row: Track) => {
    if (changing.current) return;
    changing.current = true;
    setBusy(true);
    try {
      await serviceRequest("/v1/admin/music/update", {
        ...row,
        published: !row.published,
      });
      void message.success(row.published ? "音乐已下架" : "音乐已上架");
      if (playing === row.id) setPlaying("");
    } catch (e) {
      void message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      await list.refetch();
      setBusy(false);
      changing.current = false;
    }
  };
  const accept = ".mp3,.wav,.m4a,.aac,.flac,.ogg,.webm";
  const matches = (list.data || []).filter(
    (t) =>
      (status === "all" || (status === "on") === t.published) &&
      [t.name, t.style, t.scene].some((s) =>
        s.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  return (
    <section className="admin-panel">
      <div className="admin-section-heading">
        <h2>背景音乐库</h2>
        <Space>
          <Button
            icon={<RefreshCw size={15} />}
            onClick={() => void list.refetch()}
            loading={list.isFetching}
          >
            刷新
          </Button>
          <Button
            type="primary"
            icon={<Plus size={16} />}
            onClick={() => show("new")}
          >
            上传音乐
          </Button>
        </Space>
      </div>
      <Space wrap className="admin-filters">
        <Input.Search
          aria-label="搜索背景音乐"
          placeholder="曲名、风格或场景"
          allowClear
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select
          aria-label="上架状态"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "全部状态" },
            { value: "on", label: "已上架" },
            { value: "off", label: "已下架" },
          ]}
        />
      </Space>
      {list.isError && (
        <Alert
          type="error"
          showIcon
          title="曲库读取失败"
          description={list.error.message}
        />
      )}
      <Table<Track>
        rowKey="id"
        loading={list.isPending}
        dataSource={matches}
        size="middle"
        scroll={{ x: 850 }}
        pagination={{
          pageSize: 15,
          hideOnSinglePage: true,
          showSizeChanger: false,
        }}
        locale={{ emptyText: <Empty description="没有匹配的音乐" /> }}
        columns={[
          {
            title: "曲名",
            dataIndex: "name",
            render: (name, row) => (
              <div>
                <strong>{name}</strong>
                {playing === row.id && (
                  <div>
                    <MusicPlayer key={row.id} track={row} />
                  </div>
                )}
              </div>
            ),
          },
          { title: "风格", dataIndex: "style" },
          { title: "适用场景", dataIndex: "scene" },
          { title: "时长", dataIndex: "duration", render: time },
          { title: "授权来源", dataIndex: "license", ellipsis: true },
          {
            title: "状态",
            dataIndex: "published",
            render: (v) => (
              <Tag color={v ? "green" : undefined}>
                {v ? "已上架" : "已下架"}
              </Tag>
            ),
          },
          {
            title: "操作",
            render: (_, row) => (
              <Space size={4}>
                <Button
                  type="link"
                  onClick={() => setPlaying(playing === row.id ? "" : row.id)}
                >
                  {playing === row.id ? "关闭试听" : "试听"}
                </Button>
                <Button type="link" disabled={busy} onClick={() => show(row)}>
                  编辑
                </Button>
                {row.published ? (
                  <Popconfirm
                    title="下架这首音乐？"
                    description="将从新任务的内置曲库中移除，已有任务仍可使用原音频。"
                    okText="下架"
                    cancelText="取消"
                    onConfirm={() => toggle(row)}
                  >
                    <Button type="link" disabled={busy}>
                      下架
                    </Button>
                  </Popconfirm>
                ) : (
                  <Button
                    type="link"
                    disabled={busy}
                    onClick={() => void toggle(row)}
                  >
                    上架
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />
      <Modal
        open={editing !== null}
        title={editing === "new" ? "上传背景音乐" : "编辑背景音乐"}
        okText={editing === "new" ? "上传并上架" : "保存"}
        cancelText="取消"
        onCancel={() => {
          if (!busy) setEditing(null);
        }}
        onOk={() => form.submit()}
        confirmLoading={busy}
        closable={!busy}
        maskClosable={!busy}
        forceRender
      >
        <Form
          form={form}
          layout="vertical"
          disabled={busy}
          onFinish={(values) => void save(values)}
        >
          {editing === "new" && (
            <Form.Item label="音乐文件" required>
              <Upload.Dragger
                accept={accept}
                multiple={false}
                maxCount={1}
                showUploadList={false}
                disabled={busy}
                beforeUpload={(picked) => {
                  if (picked.size > 50 * 1024 * 1024 || !picked.size) {
                    setError("请选择 50 MB 以内的非空音频文件");
                    return Upload.LIST_IGNORE;
                  }
                  if (
                    !form.getFieldValue("name") ||
                    form.getFieldValue("name") ===
                      file?.name.replace(/\.[^.]+$/, "")
                  )
                    form.setFieldValue(
                      "name",
                      picked.name.replace(/\.[^.]+$/, "").slice(0, 80),
                    );
                  setError("");
                  setFile(picked);
                  return false;
                }}
              >
                <div>
                  {file ? <Music2 size={24} /> : <UploadCloud size={24} />}
                </div>
                <strong>{file ? file.name : "点击或拖入一首音乐"}</strong>
                <div className="admin-secondary">
                  MP3、WAV、M4A、AAC、FLAC、OGG、WebM，最大 50 MB
                </div>
              </Upload.Dragger>
            </Form.Item>
          )}
          <Form.Item
            label="曲名"
            name="name"
            rules={[
              { required: true, whitespace: true, message: "请输入曲名" },
            ]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item
            label="风格"
            name="style"
            rules={[
              { required: true, whitespace: true, message: "请输入或选择风格" },
            ]}
          >
            <AutoComplete
              options={styles}
              placeholder="输入或选择风格"
              maxLength={40}
            />
          </Form.Item>
          <Form.Item
            label="适用场景"
            name="scene"
            rules={[
              { required: true, whitespace: true, message: "请输入或选择场景" },
            ]}
          >
            <AutoComplete
              options={scenes}
              placeholder="输入或选择场景"
              maxLength={40}
            />
          </Form.Item>
          <Form.Item
            label="商用授权来源"
            name="license"
            rules={[
              {
                required: true,
                whitespace: true,
                message: "请填写作者、授权方或授权说明",
              },
            ]}
          >
            <Input.TextArea
              maxLength={300}
              rows={2}
              placeholder="例如原创配乐、授权方及适用平台"
            />
          </Form.Item>
          {editing === "new" && (
            <Form.Item
              name="authorized"
              valuePropName="checked"
              rules={[
                {
                  validator: (_, v) =>
                    v ? Promise.resolve() : Promise.reject(Error("请确认授权")),
                },
              ]}
            >
              <Checkbox>已取得商用及平台分发授权</Checkbox>
            </Form.Item>
          )}
          {error && <Alert showIcon type="error" title={error} />}
        </Form>
      </Modal>
    </section>
  );
}
