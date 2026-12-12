import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Plus, RefreshCw, UserPlus } from "lucide-react";
import { serviceRequest, type SessionUser } from "@keagent/api-client";
import type {
  AccountProfile,
  AdminDevice,
  AdminAudit as AuditRow,
  AdminList,
  AdminUser,
  StoreRow,
} from "@keagent/shared-types";
import {
  Choice,
  localDate,
  money,
  planNames,
  ProfileDrawer,
  ProfileFields,
  profileValues,
  TopupButton,
  useChannel,
  useChannelSave,
  useDirectory,
} from "./ChannelForms";
import {
  accountNameRefresh,
  auth,
  dateTime,
  listPagination,
  roleLabel,
  unwrap,
  useAdminAction,
  useAdminList,
  useAdminParams,
  userLabel,
} from "./admin-api";
import AdminUserSelect from "./AdminUserSelect";
import { AccountGovernance } from "./AccountGovernance";
import { CreditReports } from "./CreditReports";
import { auditActionLabels } from "./AdminAudit";
import {
  ExpiryBadge,
  storeActivityCompactColumn,
  StoreStatusTag,
} from "./StoreActivity";

const passwordLengthRule = { min: 8, message: "至少 8 个字符" };

type AccountRowLike = {
  id: string;
  name: string;
  email: string;
  role: string;
  banned: boolean;
  banReason?: string | null;
  createdAt?: string;
};

type CreatePreset = {
  planType: "enterprise" | "personal";
  storeId?: string;
  storeName?: string;
  lockedPlan?: boolean;
};

function toAdminUser(a: AccountProfile): AdminUser {
  return {
    id: a.userId,
    name: a.name || "",
    email: a.email || "",
    role: a.role || "user",
    banned: !!a.banned,
    banReason: null,
    createdAt: a.createdAt || "",
  };
}

function IdentityTags({ profile }: { profile?: AccountProfile }) {
  if (!profile) return null;
  return (
    <>
      {profile.isStoreOwner && <Tag color="cyan">店东</Tag>}
      {profile.isAgent && <Tag color="blue">区域代理</Tag>}
      {profile.isBd && <Tag color="purple">招商经理</Tag>}
    </>
  );
}

function useAccountOperations({
  currentUser,
  pendingExit,
  setPendingExit,
}: {
  currentUser: SessionUser;
  pendingExit: AdminUser | null;
  setPendingExit: (user: AdminUser | null) => void;
}) {
  const { modal, message } = App.useApp();
  const action = useAdminAction();
  const [editing, setEditing] = useState<AccountProfile | null>(null);
  const [resetUser, setResetUser] = useState<AdminUser | null>(null);
  const [createPreset, setCreatePreset] = useState<CreatePreset | null>(null);
  const [createForm] = Form.useForm<{
    name?: string;
    identifier: string;
    planType: "enterprise" | "personal";
    storeId?: string;
  }>();
  const [openedIdentifier, setOpenedIdentifier] = useState("");
  const [passwordForm] = Form.useForm<{ password: string; confirm: string }>();

  useEffect(() => {
    if (createPreset) {
      createForm.resetFields();
      createForm.setFieldsValue({
        planType: createPreset.planType,
        storeId: createPreset.storeId,
      });
    }
  }, [createPreset, createForm]);

  function openCreate(preset: CreatePreset) {
    setCreatePreset(preset);
  }

  function confirmExit(row: AccountRowLike) {
    modal.confirm({
      title: "强制退出该用户？",
      content: (
        <p>
          {userLabel(row as AdminUser)}{" "}
          的所有登录会话将立即失效，用户需要重新登录。不会删除业务数据。
        </p>
      ),
      okText: "确认强制退出",
      cancelText: "取消",
      okButtonProps: { danger: true },
      onOk: async () => {
        if (
          !(await action.run(
            () => unwrap(auth.admin.revokeUserSessions({ userId: row.id })),
            "已撤销该用户全部登录会话",
          ))
        )
          throw new Error("强制退出失败");
      },
    });
  }

  function toggleUser(row: AccountRowLike) {
    let reason = "管理员停用账号";
    modal.confirm({
      title: row.banned ? "启用该用户？" : "停用该用户并强制退出？",
      content: (
        <>
          <p>{userLabel(row as AdminUser)}</p>
          <p>
            {row.banned
              ? "启用后，用户可以重新登录使用客户端。"
              : "停用后将阻止登录，并撤销现有会话。用户的房源和制作记录会保留。"}
          </p>
          {!row.banned && (
            <Input
              aria-label="停用原因"
              defaultValue={reason}
              maxLength={200}
              onChange={(event) => {
                reason = event.target.value;
              }}
            />
          )}
        </>
      ),
      okText: row.banned ? "确认启用" : "确认停用",
      cancelText: "取消",
      okButtonProps: { danger: !row.banned },
      onOk: async () => {
        if (!row.banned && !reason.trim()) {
          message.error("请填写停用原因");
          throw new Error("缺少停用原因");
        }
        if (
          !(await action.run(
            () =>
              row.banned
                ? unwrap(auth.admin.unbanUser({ userId: row.id }))
                : unwrap(
                    auth.admin.banUser({
                      userId: row.id,
                      banReason: reason.trim(),
                    }),
                  ),
            row.banned ? "用户已启用" : "用户已停用，登录会话已撤销",
          ))
        )
          throw new Error("账号状态更新失败");
      },
    });
  }

  async function resetPassword() {
    if (!resetUser) return;
    let values;
    try {
      values = await passwordForm.validateFields();
    } catch {
      return;
    }
    let changed = false;
    const success = await action.run(async () => {
      await unwrap(
        auth.admin.setUserPassword({
          userId: resetUser.id,
          newPassword: values.password,
        }),
      );
      changed = true;
      passwordForm.resetFields();
      await unwrap(auth.admin.revokeUserSessions({ userId: resetUser.id }));
    }, "密码已重置，全部登录会话已撤销");
    if (success) {
      setResetUser(null);
      setPendingExit(null);
    } else if (changed) {
      setPendingExit(resetUser);
      setResetUser(null);
    }
  }

  function renderModals() {
    const createTitle = createPreset?.storeName
      ? `在「${createPreset.storeName}」新增企业账号`
      : createPreset?.planType === "personal" && createPreset.lockedPlan
        ? "新增个人客户"
        : "创建普通用户";

    return (
      <>
        {editing && (
          <ProfileDrawer profile={editing} close={() => setEditing(null)} />
        )}
        <Modal
          title={createTitle}
          open={!!createPreset}
          onCancel={() => {
            if (!action.busy) {
              setCreatePreset(null);
              createForm.resetFields();
            }
          }}
          onOk={() => createForm.submit()}
          okText="确认创建"
          cancelText="取消"
          confirmLoading={action.busy}
          destroyOnHidden
        >
          <p className="admin-secondary">
            填写手机号或邮箱即可开户。初始密码为
            0123456789，用户登录后可自行修改。
          </p>
          <Form
            form={createForm}
            initialValues={{
              planType: createPreset?.planType ?? "personal",
              storeId: createPreset?.storeId,
            }}
            layout="vertical"
            className="admin-block"
            onFinish={async (values) => {
              if (
                await action.run(async () => {
                  const identifier = values.identifier.trim().toLowerCase();
                  const { ticket } = await serviceRequest<{ ticket: string }>(
                    "/api/auth/staff/prepare",
                    { identifier },
                  );
                  await serviceRequest("/v1/admin/accounts/open", {
                    ...profileValues(values),
                    name: values.name?.trim(),
                    identifier,
                    ticket,
                  });
                  setOpenedIdentifier(identifier);
                }, "账号已开通")
              ) {
                setCreatePreset(null);
                createForm.resetFields();
              }
            }}
          >
            <Form.Item
              name="identifier"
              label="手机号或邮箱"
              rules={[
                { required: true, message: "请输入手机号或邮箱" },
                {
                  pattern:
                    /^(?:(?:\+86)?1[3-9]\d{9}|[^\s@]+@[^\s@]+\.[^\s@]+)$/,
                  transform: (value) => value?.trim(),
                  message: "请输入有效的手机号或邮箱",
                },
              ]}
            >
              <Input
                placeholder="请输入手机号，也可填写邮箱"
                autoComplete="off"
                maxLength={254}
              />
            </Form.Item>
            <Form.Item
              name="name"
              label="用户姓名（选填）"
              rules={[{ max: 60 }]}
            >
              <Input autoComplete="off" />
            </Form.Item>
            <ProfileFields
              opening
              lockedPlan={
                createPreset?.lockedPlan ? createPreset.planType : undefined
              }
              lockedStoreId={createPreset?.storeId}
            />
          </Form>
        </Modal>

        <Modal
          title="账号已开通"
          open={!!openedIdentifier}
          onCancel={() => setOpenedIdentifier("")}
          footer={
            <Button type="primary" onClick={() => setOpenedIdentifier("")}>
              完成
            </Button>
          }
        >
          <p>登录账号　{openedIdentifier}</p>
          <p>初始密码　0123456789</p>
          <Typography.Text
            copyable={{
              text: `温度家登录账号：${openedIdentifier}\n初始密码：0123456789`,
            }}
          >
            复制登录信息
          </Typography.Text>
        </Modal>

        <Modal
          title="重置密码并强制退出"
          open={!!resetUser}
          onCancel={() => {
            if (!action.busy) {
              setResetUser(null);
              passwordForm.resetFields();
            }
          }}
          onOk={() => void resetPassword()}
          okText="确认重置并强制退出"
          cancelText="取消"
          confirmLoading={action.busy}
          destroyOnHidden
        >
          <p>{resetUser ? userLabel(resetUser) : ""}</p>
          <Alert
            type="warning"
            showIcon
            title="新密码将立即生效"
            description="随后撤销该用户的全部登录会话，用户需要使用新密码重新登录。"
          />
          <Form form={passwordForm} layout="vertical" className="admin-block">
            <Form.Item
              name="password"
              label="新密码"
              rules={[
                { required: true, message: "请输入新密码" },
                passwordLengthRule,
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              name="confirm"
              label="确认新密码"
              dependencies={["password"]}
              rules={[
                { required: true, message: "请再次输入新密码" },
                ({ getFieldValue }) => ({
                  validator: (_, value) =>
                    !value || getFieldValue("password") === value
                      ? Promise.resolve()
                      : Promise.reject(new Error("两次密码不一致")),
                }),
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
          </Form>
        </Modal>
      </>
    );
  }

  return {
    action,
    currentUser,
    pendingExit,
    setEditing,
    setResetUser,
    openCreate,
    confirmExit,
    toggleUser,
    renderModals,
  };
}

type AccountOps = ReturnType<typeof useAccountOperations>;

function StoreMembersSubtable({
  store,
  members,
  ownerProfile,
  ops,
}: {
  store: StoreRow;
  members: AccountProfile[];
  ownerProfile?: AccountProfile;
  ops: AccountOps;
}) {
  const { setParams } = useAdminParams();
  const { save, busy } = useChannelSave();
  const isFull = store.seatsUsed >= store.seatLimit;
  const ownerNotInStore =
    ownerProfile &&
    !(
      ownerProfile.planType === "enterprise" &&
      ownerProfile.storeId === store.id
    );

  return (
    <div className="admin-subpanel">
      <div className="admin-toolbar" style={{ marginBottom: 12 }}>
        <Space wrap size={10}>
          <strong>「{store.name}」企业成员</strong>
          <Tag color={isFull ? "red" : "blue"} className="admin-num">
            席位 {store.seatsUsed} / {store.seatLimit}
          </Tag>
          {ownerProfile && (
            <span className="admin-secondary" style={{ marginTop: 0 }}>
              店东：{ownerProfile.name}（{ownerProfile.email}）
            </span>
          )}
        </Space>
        <Space wrap>
          {ownerNotInStore && !isFull && (
            <Button
              size="small"
              loading={busy}
              onClick={() =>
                void save(
                  "accounts/" +
                    encodeURIComponent(ownerProfile.userId) +
                    "/profile",
                  {
                    planType: "enterprise",
                    storeId: store.id,
                    userId: ownerProfile.userId,
                  },
                  "PUT",
                )
              }
            >
              将店东划入本店企业席位
            </Button>
          )}
          <Button
            size="small"
            type="primary"
            icon={<UserPlus size={14} />}
            disabled={isFull || effectiveStatus(store) !== "active"}
            onClick={() =>
              ops.openCreate({
                planType: "enterprise",
                storeId: store.id,
                storeName: store.name,
                lockedPlan: true,
              })
            }
          >
            {isFull ? "席位已满" : "在本店新增账号"}
          </Button>
        </Space>
      </div>
      <Table<AccountProfile>
        size="small"
        rowKey="userId"
        dataSource={members}
        pagination={false}
        scroll={{ x: 760 }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="该门店暂未绑定企业成员，可点击右上角「在本店新增账号」，或从「个人客户」移入。"
            />
          ),
        }}
        columns={[
          {
            title: "成员",
            render: (_, m) => (
              <div className="admin-user-cell">
                <div className="admin-user-cell-head">
                  <Button
                    type="link"
                    className="admin-cell-link"
                    onClick={() => setParams({ userId: m.userId }, false)}
                  >
                    {m.name || "未命名用户"}
                  </Button>
                  {m.userId === store.ownerUserId && (
                    <Tag color="cyan">店东</Tag>
                  )}
                  {!m.openGrantDone && <Tag color="orange">待补档</Tag>}
                </div>
                <span className="admin-secondary" title={m.email}>
                  {m.email}
                </span>
              </div>
            ),
          },
          {
            title: "充值 / 赠送积分",
            align: "right",
            width: 136,
            render: (_, m) => (
              <span className="admin-num">
                <strong>{(m.purchased ?? 0).toLocaleString("zh-CN")}</strong> /{" "}
                {(m.granted ?? 0).toLocaleString("zh-CN")}
              </span>
            ),
          },
          {
            title: "到期时间",
            width: 112,
            render: (_, m) => (
              <ExpiryBadge
                expiresAt={
                  [m.expiresAt, store.expiresAt]
                    .filter((v): v is string => !!v)
                    .sort((x, y) => Date.parse(x) - Date.parse(y))[0]
                }
              />
            ),
          },
          {
            title: "状态",
            width: 72,
            render: (_, m) => (
              <Tag color={m.banned ? "default" : "green"}>
                {m.banned ? "已停用" : "正常"}
              </Tag>
            ),
          },
          {
            title: "操作",
            align: "right",
            width: 264,
            render: (_, m) => {
              const row = toAdminUser(m);
              const isSelf = m.userId === ops.currentUser.userId;
              return (
                <Space className="admin-row-actions" size={2}>
                  <TopupButton userId={m.userId} buttonType="link" />
                  <Button type="link" onClick={() => ops.setEditing(m)}>
                    {m.openGrantDone ? "调整归属" : "补档发分"}
                  </Button>
                  <Button
                    type="link"
                    disabled={ops.action.busy || isSelf || !!ops.pendingExit}
                    onClick={() => ops.setResetUser(row)}
                  >
                    重置密码
                  </Button>
                  <Button
                    type="link"
                    danger={!m.banned}
                    disabled={ops.action.busy || isSelf}
                    onClick={() => ops.toggleUser(row)}
                  >
                    {m.banned ? "启用" : "停用"}
                  </Button>
                </Space>
              );
            },
          },
        ]}
      />
    </div>
  );
}

function StoresAndEnterpriseTab({
  ops,
  initialSearch,
}: {
  ops: AccountOps;
  initialSearch: string;
}) {
  const dir = useDirectory();
  const policy = useChannel<Record<string, number>>("channel/policy");
  const storesQuery = useChannel<StoreRow[]>("stores");
  const { save, busy } = useChannelSave();
  const [search, setSearch] = useState(initialSearch);
  const [statusFilter, setStatusFilter] = useState("");
  const [editingStore, setEditingStore] = useState<Partial<StoreRow> | null>(
    null,
  );
  const [newStoreId, setNewStoreId] = useState("");
  const [storeForm] = Form.useForm();

  const membersByStore = useMemo(() => {
    const map = new Map<string, AccountProfile[]>();
    for (const a of dir.accounts) {
      if (a.planType === "enterprise" && a.storeId) {
        const list = map.get(a.storeId) ?? [];
        list.push(a);
        map.set(a.storeId, list);
      }
    }
    return map;
  }, [dir.accounts]);

  const accountById = useMemo(
    () => new Map(dir.accounts.map((a) => [a.userId, a])),
    [dir.accounts],
  );

  const label = (opts: { label: string; value: string }[], v?: string) =>
    (v && opts.find((x) => x.value === v)?.label) || (
      <span className="admin-empty-val">—</span>
    );

  const filteredStores = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (storesQuery.data ?? []).filter((s) => {
      if (statusFilter && effectiveStatus(s) !== statusFilter) return false;
      if (!q) return true;
      const owner = accountById.get(s.ownerUserId);
      const members = membersByStore.get(s.id) ?? [];
      const hay = [
        s.name,
        s.cityName,
        s.cityCode,
        owner?.name,
        owner?.email,
        ...members.flatMap((m) => [m.name, m.email]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [storesQuery.data, search, statusFilter, accountById, membersByStore]);

  const totalEnterpriseUsers = useMemo(
    () =>
      dir.accounts.filter((a) => a.planType === "enterprise" && !!a.storeId)
        .length,
    [dir.accounts],
  );

  function openStoreModal(row: Partial<StoreRow>) {
    setNewStoreId(crypto.randomUUID());
    storeForm.resetFields();
    storeForm.setFieldsValue({
      ...row,
      expiresAt: localDate(row.expiresAt),
      status: row.status || "active",
    });
    setEditingStore(row);
  }

  const isExisting = !!editingStore?.id;

  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <div>
          <h2>门店与企业用户（按店东聚合）</h2>
          <p className="admin-secondary">
            展开门店可管理成员、开户和充值。
            <Link to="/admin/renewals?kind=store">办理续费</Link> ·{" "}
            <Link to="/admin/store-benefits">席位与共享积分</Link>
          </p>
        </div>
        <Space wrap>
          <Button
            icon={<RefreshCw size={14} />}
            loading={storesQuery.isFetching}
            onClick={() => void storesQuery.refetch()}
          >
            刷新
          </Button>
          <Button
            type="primary"
            icon={<Plus size={15} />}
            onClick={() => openStoreModal({})}
          >
            新增门店
          </Button>
        </Space>
      </div>

      <div className="admin-filter-strip">
        <Space wrap>
          <Input.Search
            defaultValue={initialSearch}
            placeholder="搜索门店名、城市、店东或成员姓名/手机号/邮箱"
            allowClear
            style={{ width: 290 }}
            onSearch={setSearch}
            onChange={(e) => !e.target.value && setSearch("")}
          />
          <Select
            placeholder="全部门店状态"
            allowClear
            style={{ width: 140 }}
            value={statusFilter || undefined}
            onChange={(v) => setStatusFilter(v || "")}
            options={[
              { value: "active", label: "有效" },
              { value: "pending", label: "待开通" },
              { value: "disabled", label: "已停用" },
              { value: "expired", label: "已到期" },
            ]}
          />
        </Space>
        <div className="admin-summary-strip">
          <span>
            门店 <strong>{filteredStores.length}</strong> 家
          </span>
          <span>
            在店企业账号 <strong>{totalEnterpriseUsers}</strong> 个
          </span>
        </div>
      </div>

      {storesQuery.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="门店列表加载失败"
          description={storesQuery.error.message}
        />
      )}

      <Table<StoreRow>
        className="admin-stores-table"
        size="small"
        rowKey="id"
        tableLayout="fixed"
        loading={storesQuery.isLoading}
        dataSource={filteredStores}
        scroll={{ x: 880 }}
        locale={{ emptyText: <Empty description="暂无符合条件的门店" /> }}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        expandable={{
          columnWidth: 34,
          expandedRowRender: (store) => (
            <StoreMembersSubtable
              store={store}
              members={membersByStore.get(store.id) ?? []}
              ownerProfile={accountById.get(store.ownerUserId)}
              ops={ops}
            />
          ),
        }}
        columns={[
          {
            title: "门店",
            render: (_, row) => (
              <div className="admin-user-cell">
                <div className="admin-user-cell-head">
                  <strong
                    className="admin-ellipsis"
                    style={{ fontWeight: 550 }}
                    title={row.name}
                  >
                    {row.name}
                  </strong>
                  <StoreStatusTag status={effectiveStatus(row)} />
                </div>
                <span className="admin-secondary">
                  {row.cityName || row.cityCode || "未填城市"}
                </span>
              </div>
            ),
          },
          {
            title: "店东",
            render: (_, row) => {
              const owner = accountById.get(row.ownerUserId);
              if (!owner) return <span className="admin-empty-val">—</span>;
              return (
                <div className="admin-user-cell">
                  <strong
                    className="admin-ellipsis"
                    style={{ fontWeight: 550 }}
                    title={owner.name || "未命名"}
                  >
                    {owner.name || "未命名"}
                  </strong>
                  <span className="admin-secondary" title={owner.email}>
                    {owner.email}
                  </span>
                </div>
              );
            },
          },
          {
            title: "代理 / 招商",
            width: 100,
            render: (_, row) => {
              const agentText = label(dir.agents, row.agentId);
              const bdText = label(dir.managers, row.bdId);
              return (
                <div className="admin-user-cell">
                  <span className="admin-ellipsis">代理：{agentText}</span>
                  <span className="admin-secondary">招商：{bdText}</span>
                </div>
              );
            },
          },
          {
            title: "席位",
            width: 58,
            align: "center",
            render: (_, row) => (
              <Tag
                color={row.seatsUsed >= row.seatLimit ? "red" : "blue"}
                className="admin-num admin-compact-tag"
              >
                {row.seatsUsed}/{row.seatLimit}
              </Tag>
            ),
          },
          {
            title: "本月充值",
            align: "right",
            width: 78,
            render: (_, row) => (
              <span className="admin-num">
                {money(row.monthTopupFen ?? "0", true)}
              </span>
            ),
          },
          storeActivityCompactColumn,
          {
            title: "到期时间",
            width: 90,
            render: (_, row) => (
              <ExpiryBadge mode={row.expiryMode} expiresAt={row.expiresAt} />
            ),
          },
          {
            title: "操作",
            width: 132,
            align: "right",
            render: (_, row) => (
              <Space className="admin-row-actions" size={2}>
                <Button type="link" onClick={() => openStoreModal(row)}>
                  编辑门店
                </Button>
                <Button
                  type="link"
                  disabled={
                    row.seatsUsed >= row.seatLimit ||
                    effectiveStatus(row) !== "active"
                  }
                  onClick={() =>
                    ops.openCreate({
                      planType: "enterprise",
                      storeId: row.id,
                      storeName: row.name,
                      lockedPlan: true,
                    })
                  }
                >
                  + 开号
                </Button>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={!!editingStore}
        title={isExisting ? "编辑门店" : "新增企业门店"}
        onCancel={() => setEditingStore(null)}
        onOk={() => storeForm.submit()}
        confirmLoading={busy}
        forceRender
      >
        <Form
          form={storeForm}
          layout="vertical"
          onFinish={async (v) => {
            const body: Record<string, unknown> = {
              ...v,
              id: editingStore?.id || newStoreId,
              expiresAt: v.expiresAt
                ? new Date(v.expiresAt).toISOString()
                : null,
            };
            if (
              isExisting &&
              v.expiresAt === localDate(editingStore?.expiresAt)
            )
              delete body.expiresAt;
            for (const k of [
              "agentId",
              "bdId",
              "ownerUserId",
              "referrerUserId",
            ]) {
              if (k in v) body[k] = v[k] || "";
            }
            if (await save("stores", body, isExisting ? "PUT" : "POST")) {
              setEditingStore(null);
            }
          }}
        >
          <Alert
            className="admin-notice"
            type="info"
            showIcon
            title="指定店东后该账号可登录只读渠道后台；展开本门店即可直接管理店东与全部企业成员。"
          />
          <Form.Item
            name="name"
            label="门店名称"
            rules={[{ required: true, message: "请输入门店名称" }]}
          >
            <Input />
          </Form.Item>
          <Choice name="ownerUserId" label="店东账号" options={dir.users} />
          <Choice name="agentId" label="区域代理" options={dir.agents} />
          <Choice name="bdId" label="招商经理" options={dir.managers} />
          <Choice name="referrerUserId" label="转介绍人" options={dir.users} />
          <Choice name="cityCode" label="城市" options={dir.cities} />
          <Form.Item
            name="expiresAt"
            label="到期时间"
            extra={
              !isExisting
                ? "留空按套餐开通 " +
                  (policy.data?.storeValidityYears ?? 2) +
                  " 年"
                : "永久有效及批量延期可在「续费与到期」办理"
            }
          >
            <Input type="datetime-local" />
          </Form.Item>
          {isExisting && (
            <Form.Item name="seatLimit" label="席位上限">
              <InputNumber min={1} max={200} style={{ width: "100%" }} />
            </Form.Item>
          )}
          <Choice
            name="status"
            label="状态"
            options={[
              { value: "active", label: "有效" },
              { value: "pending", label: "待开通" },
              { value: "disabled", label: "停用" },
              { value: "expired", label: "到期" },
            ]}
          />
          {!isExisting && (
            <>
              <Form.Item name="recordOrder" valuePropName="checked">
                <Checkbox>
                  同步登记 {money(policy.data?.storeDeployFeeFen ?? 349900)}{" "}
                  门店部署收款并发放奖励
                </Checkbox>
              </Form.Item>
              <Form.Item name="payNote" label="收款备注">
                <Input />
              </Form.Item>
            </>
          )}
          <Form.Item name="note" label="备注">
            <Input />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}

type AccountStatus = "enabled" | "disabled" | "all";

function AccountStatusFilter({
  value,
  counts,
  onChange,
}: {
  value: AccountStatus;
  counts?: { enabled: number; disabled: number };
  onChange: (status: AccountStatus) => void;
}) {
  const options = [
    { key: "enabled", label: "已启用", count: counts?.enabled },
    { key: "disabled", label: "已停用", count: counts?.disabled },
    {
      key: "all",
      label: "全部",
      count: counts && counts.enabled + counts.disabled,
    },
  ] as const;
  return (
    <Space wrap role="group" aria-label="按账号状态筛选">
      {options.map(({ key, label, count }) => (
        <Button
          key={key}
          aria-pressed={key === value}
          type={key === value ? "primary" : "default"}
          onClick={() => onChange(key)}
        >
          {label} {count ?? "—"} 人
        </Button>
      ))}
    </Space>
  );
}

function PersonalCustomersTab({ ops }: { ops: AccountOps }) {
  const { setParams } = useAdminParams();
  const policy = useChannel<Record<string, number>>("channel/policy");
  const pricing = useChannel<{ personalMultiplier: number }>("credits/pricing");
  const accountsQuery = useChannel<AccountProfile[]>("accounts");
  const [search, setSearch] = useState("");
  const [filterState, setFilterState] = useState("");
  const [status, setStatus] = useState<AccountStatus>("enabled");

  const personalRows = useMemo(
    () =>
      (accountsQuery.data ?? []).filter(
        (a) => a.planType === "personal" && !(a.role || "").includes("admin"),
      ),
    [accountsQuery.data],
  );

  const nowMs = Date.now();
  const matching = useMemo(() => {
    const q = search.trim().toLowerCase();
    return personalRows.filter((a) => {
      if (filterState === "expired") {
        if (!a.expiresAt || Date.parse(a.expiresAt) > nowMs) return false;
      }
      if (filterState === "expiring") {
        if (!a.expiresAt) return false;
        const diff = Date.parse(a.expiresAt) - nowMs;
        if (diff <= 0 || diff > 30 * 24 * 60 * 60 * 1000) return false;
      }
      if (filterState === "unprovisioned" && a.openGrantDone) return false;
      if (!q) return true;
      return [a.name, a.email, a.bdName, a.userId]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [personalRows, search, filterState, nowMs]);
  const disabled = matching.filter((a) => a.banned).length;
  const filtered =
    status === "all"
      ? matching
      : matching.filter((a) => !!a.banned === (status === "disabled"));

  return (
    <section className="admin-panel admin-table-panel">
      <div className="admin-section-heading">
        <div>
          <h2>
            个人客户（{money(policy.data?.personalAnnualFeeFen ?? 44900)}/年 ·
            独立账号）
          </h2>
          <p className="admin-secondary">
            独立管理的个人版经纪人账号（单价为企业版 ×
            {pricing.data?.personalMultiplier ?? 1.5}
            ，充值默认不分润）。
            <Link to="/admin/renewals?kind=personal">查看到期名单与续费</Link>
          </p>
        </div>
        <Space wrap>
          <Button
            icon={<RefreshCw size={14} />}
            loading={accountsQuery.isFetching}
            onClick={() => void accountsQuery.refetch()}
          >
            刷新
          </Button>
          <Button
            type="primary"
            icon={<Plus size={15} />}
            onClick={() =>
              ops.openCreate({ planType: "personal", lockedPlan: true })
            }
          >
            新增个人客户
          </Button>
        </Space>
      </div>

      <div className="admin-filter-strip">
        <Space wrap>
          <Input.Search
            placeholder="搜索姓名、手机号、邮箱或招商经理"
            allowClear
            style={{ width: 270 }}
            onSearch={setSearch}
            onChange={(e) => !e.target.value && setSearch("")}
          />
          <Select
            aria-label="客户业务状态"
            placeholder="全部业务状态"
            allowClear
            style={{ width: 150 }}
            value={filterState || undefined}
            onChange={(v) => setFilterState(v || "")}
            options={[
              { value: "expiring", label: "30 天内到期" },
              { value: "expired", label: "已到期" },
              { value: "unprovisioned", label: "待补档发分" },
            ]}
          />
        </Space>
        <AccountStatusFilter
          value={status}
          onChange={setStatus}
          counts={
            accountsQuery.data && {
              enabled: matching.length - disabled,
              disabled,
            }
          }
        />
      </div>

      {accountsQuery.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="个人客户加载失败"
          description={accountsQuery.error.message}
        />
      )}

      <Table<AccountProfile>
        key={JSON.stringify([search, filterState, status])}
        size="small"
        rowKey="userId"
        loading={accountsQuery.isLoading}
        dataSource={filtered}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: <Empty description="暂无符合条件的个人客户" /> }}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        columns={[
          {
            title: "客户",
            width: 260,
            render: (_, a) => (
              <div className="admin-user-cell">
                <div className="admin-user-cell-head">
                  <Button
                    type="link"
                    className="admin-cell-link"
                    onClick={() => setParams({ userId: a.userId }, false)}
                  >
                    {a.name || "未命名用户"}
                  </Button>
                  <IdentityTags profile={a} />
                  {!a.openGrantDone && <Tag color="orange">待补档</Tag>}
                </div>
                <span className="admin-secondary">{a.email}</span>
              </div>
            ),
          },
          {
            title: "充值 / 赠送积分",
            align: "right",
            width: 150,
            render: (_, a) => (
              <span className="admin-num">
                <strong>{(a.purchased ?? 0).toLocaleString("zh-CN")}</strong> /{" "}
                {(a.granted ?? 0).toLocaleString("zh-CN")}
              </span>
            ),
          },
          {
            title: "直属招商经理",
            width: 140,
            render: (_, a) =>
              a.bdName || <span className="admin-empty-val">—</span>,
          },
          {
            title: "到期时间",
            width: 195,
            render: (_, a) => (
              <ExpiryBadge mode={a.expiryMode} expiresAt={a.expiresAt} />
            ),
          },
          {
            title: "状态",
            width: 84,
            render: (_, a) => (
              <Tag color={a.banned ? "default" : "green"}>
                {a.banned ? "已停用" : "正常"}
              </Tag>
            ),
          },
          {
            title: "操作",
            align: "right",
            width: 310,
            render: (_, a) => {
              const row = toAdminUser(a);
              const isSelf = a.userId === ops.currentUser.userId;
              return (
                <Space className="admin-row-actions" size={2}>
                  <TopupButton userId={a.userId} buttonType="link" />
                  <Button type="link" onClick={() => ops.setEditing(a)}>
                    {a.openGrantDone ? "转入门店/续期" : "补档发分"}
                  </Button>
                  <Button
                    type="link"
                    disabled={ops.action.busy || isSelf || !!ops.pendingExit}
                    onClick={() => ops.setResetUser(row)}
                  >
                    重置密码
                  </Button>
                  <Button
                    type="link"
                    danger={!a.banned}
                    disabled={ops.action.busy || isSelf}
                    onClick={() => ops.toggleUser(row)}
                  >
                    {a.banned ? "启用" : "停用"}
                  </Button>
                </Space>
              );
            },
          },
        ]}
      />
    </section>
  );
}

function AllUsersTab({ ops }: { ops: AccountOps }) {
  const { params, setParams } = useAdminParams();
  const query = useAdminList("users");
  useEffect(() => {
    const page = query.data;
    if (page && page.offset > 0 && page.offset >= page.total) {
      const last = Math.max(0, Math.ceil(page.total / page.limit) - 1);
      setParams(
        { offset: last ? String(last * page.limit) : undefined },
        false,
      );
    }
  }, [query.data, setParams]);
  const banned = params.get("banned");
  const status =
    banned === "true" ? "disabled" : banned === "all" ? "all" : "enabled";
  const profiles = useChannel<AccountProfile[]>("accounts");
  const profileByUser = new Map(
    (profiles.data ?? []).map((p) => [p.userId, p]),
  );

  return (
    <section
      className="admin-panel admin-table-panel"
      aria-labelledby="admin-users-list"
    >
      <div className="admin-section-heading">
        <div>
          <h2 id="admin-users-list">全部账号与管理员</h2>
          <p className="admin-secondary">
            全局检索任意账号（含企业版、个人版、渠道合作方与系统管理员），支持补全归属、停用与强制退出。
          </p>
        </div>
        <Button
          type="primary"
          icon={<Plus size={15} />}
          onClick={() => ops.openCreate({ planType: "personal" })}
        >
          创建用户
        </Button>
      </div>
      <div className="admin-toolbar">
        <Space wrap>
          <Input.Search
            key={params.get("q") || ""}
            aria-label="搜索用户"
            placeholder="搜索姓名、手机号或邮箱"
            defaultValue={params.get("q") || ""}
            onSearch={(q) => setParams({ q: q || undefined })}
            allowClear
            style={{ width: 260 }}
          />
          <Select
            aria-label="用户角色"
            placeholder="全部角色"
            value={params.get("role") || undefined}
            onChange={(role) => setParams({ role })}
            allowClear
            style={{ width: 136 }}
            options={[
              { value: "user", label: "普通用户" },
              { value: "admin", label: "管理员" },
            ]}
          />
          <AccountStatusFilter
            value={status}
            counts={query.data?.statusCounts}
            onChange={(next) =>
              setParams({
                banned:
                  next === "all"
                    ? "all"
                    : next === "disabled"
                      ? "true"
                      : "false",
              })
            }
          />
        </Space>
        <Button
          icon={<RefreshCw size={14} />}
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          刷新列表
        </Button>
      </div>
      {query.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="用户列表加载失败"
          description={query.error.message}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      <Table<AdminUser>
        size="small"
        rowKey="id"
        loading={query.isPending || query.isFetching}
        dataSource={query.data?.items || []}
        pagination={listPagination(query.data, params, setParams)}
        scroll={{ x: 1320 }}
        locale={{
          emptyText: (
            <Empty description="没有符合条件的用户。可调整搜索或账号筛选。" />
          ),
        }}
        columns={[
          {
            title: "用户",
            key: "user",
            width: 280,
            render: (_, row) => {
              const p = profileByUser.get(row.id);
              return (
                <div className="admin-user-cell">
                  <div className="admin-user-cell-head">
                    <Button
                      type="link"
                      className="admin-cell-link"
                      onClick={() => setParams({ userId: row.id }, false)}
                    >
                      {row.name || "未命名用户"}
                    </Button>
                    {row.id === ops.currentUser.userId && (
                      <Tooltip title="不能在此停用、重置密码或强制退出自己。">
                        <Tag color="blue">当前账号</Tag>
                      </Tooltip>
                    )}
                    <IdentityTags profile={p} />
                  </div>
                  <span className="admin-secondary">{row.email}</span>
                </div>
              );
            },
          },
          {
            title: "版本",
            width: 96,
            render: (_, row) => {
              const p = profileByUser.get(row.id);
              if (row.role.includes("admin"))
                return <span className="admin-empty-val">—</span>;
              if (p && !p.openGrantDone)
                return <Tag color="orange">待补档</Tag>;
              return p ? (
                <Tag color={p.planType === "enterprise" ? "blue" : "default"}>
                  {planNames[p.planType]}
                </Tag>
              ) : (
                "—"
              );
            },
          },
          {
            title: "所属门店",
            width: 150,
            render: (_, row) =>
              profileByUser.get(row.id)?.storeName || (
                <span className="admin-empty-val">—</span>
              ),
          },
          {
            title: "到期时间",
            width: 195,
            render: (_, row) => (
              <ExpiryBadge expiresAt={profileByUser.get(row.id)?.expiresAt} />
            ),
          },
          {
            title: "角色",
            dataIndex: "role",
            width: 110,
            render: (value: string) => (
              <Tag color={value.includes("admin") ? "purple" : "default"}>
                {roleLabel(value)}
              </Tag>
            ),
          },
          {
            title: "状态",
            key: "state",
            width: 90,
            render: (_, row) => (
              <Tag color={row.banned ? "default" : "green"}>
                {row.banned ? "已停用" : "正常"}
              </Tag>
            ),
          },
          {
            title: "创建时间",
            dataIndex: "createdAt",
            width: 170,
            render: dateTime,
          },
          {
            title: "操作",
            align: "right",
            key: "actions",
            width: 280,
            render: (_, row) => {
              const p = profileByUser.get(row.id);
              return (
                <Space className="admin-row-actions" size={2}>
                  <TopupButton userId={row.id} buttonType="link" />
                  {p && (
                    <Button type="link" onClick={() => ops.setEditing(p)}>
                      {p.openGrantDone ? "调整归属" : "补档发分"}
                    </Button>
                  )}
                  <Button
                    type="link"
                    disabled={
                      ops.action.busy || row.id === ops.currentUser.userId
                    }
                    danger={!row.banned}
                    onClick={() => ops.toggleUser(row)}
                  >
                    {row.banned ? "启用" : "停用"}
                  </Button>
                  <Button
                    type="link"
                    disabled={
                      ops.action.busy ||
                      row.id === ops.currentUser.userId ||
                      !!ops.pendingExit
                    }
                    onClick={() => ops.setResetUser(row)}
                  >
                    重置密码
                  </Button>
                  <Button
                    type="link"
                    disabled={
                      ops.action.busy || row.id === ops.currentUser.userId
                    }
                    onClick={() => ops.confirmExit(row)}
                  >
                    强退
                  </Button>
                </Space>
              );
            },
          },
        ]}
      />
    </section>
  );
}

function DevicesTable() {
  const { modal } = App.useApp();
  const { params, setParams } = useAdminParams();
  const query = useAdminList("devices");
  const action = useAdminAction();
  return (
    <section
      className="admin-panel admin-table-panel"
      aria-labelledby="admin-devices-list"
    >
      <div className="admin-section-heading">
        <div>
          <h2 id="admin-devices-list">绑定设备</h2>
          <p className="admin-secondary">
            最近活动为设备最后一次上报时间。解绑会撤销设备的业务访问权限，本机文件会保留。
          </p>
        </div>
      </div>
      <div className="admin-toolbar">
        <Space wrap>
          <Input.Search
            key={params.get("q") || ""}
            aria-label="搜索设备"
            placeholder="搜索设备或用户姓名、邮箱"
            defaultValue={params.get("q") || ""}
            onSearch={(q) => setParams({ q: q || undefined })}
            allowClear
            style={{ width: 260 }}
          />
          <Select
            aria-label="设备绑定状态"
            placeholder="全部绑定状态"
            value={params.get("revoked") || undefined}
            onChange={(revoked) => setParams({ revoked })}
            allowClear
            style={{ width: 148 }}
            options={[
              { value: "false", label: "已绑定" },
              { value: "true", label: "已解绑" },
            ]}
          />
          <AdminUserSelect
            value={params.get("ownerId") || undefined}
            onChange={(ownerId) => setParams({ ownerId })}
            label="所属用户"
          />
        </Space>
        <Button
          icon={<RefreshCw size={14} />}
          loading={query.isFetching}
          onClick={() => void query.refetch()}
        >
          刷新列表
        </Button>
      </div>
      {query.error && (
        <Alert
          className="admin-notice"
          type="error"
          showIcon
          title="设备列表加载失败"
          description={query.error.message}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      <Table<AdminDevice>
        size="small"
        rowKey="id"
        loading={query.isPending || query.isFetching}
        dataSource={query.data?.items || []}
        pagination={listPagination(query.data, params, setParams)}
        scroll={{ x: 760 }}
        locale={{
          emptyText: (
            <Empty description="没有符合条件的设备。可调整搜索或绑定状态。" />
          ),
        }}
        columns={[
          {
            title: "设备名称",
            dataIndex: "name",
            render: (value) => (
              <strong style={{ fontWeight: 550 }}>
                {value || "未命名设备"}
              </strong>
            ),
          },
          {
            title: "所属用户",
            key: "owner",
            render: (_, row) => (
              <Button
                type="link"
                className="admin-cell-link"
                onClick={() => setParams({ userId: row.ownerId }, false)}
              >
                {userLabel(row.owner, row.ownerId)}
              </Button>
            ),
          },
          {
            title: "操作系统",
            dataIndex: "platform",
            width: 120,
            render: (value: string) => (
              <Tag>
                {{
                  win32: "Windows",
                  darwin: "macOS",
                  linux: "Linux",
                  web: "浏览器",
                  test: "测试设备",
                }[value] || (value ? "其他系统" : "未记录")}
              </Tag>
            ),
          },
          {
            title: "绑定状态",
            key: "state",
            width: 110,
            render: (_, row) => (
              <Tag color={row.revoked ? "default" : "green"}>
                {row.revoked ? "已解绑" : "已绑定"}
              </Tag>
            ),
          },
          {
            title: "最近活动",
            dataIndex: "lastSeenAt",
            width: 180,
            render: dateTime,
          },
          {
            title: "操作",
            align: "right",
            key: "action",
            width: 110,
            render: (_, row) => (
              <Button
                type="link"
                danger
                className="admin-row-actions"
                disabled={row.revoked || action.busy}
                onClick={() =>
                  modal.confirm({
                    title: "解绑该设备？",
                    content: (
                      <>
                        <p>
                          {row.name || "未命名设备"} ·{" "}
                          {userLabel(row.owner, row.ownerId)}
                        </p>
                        <p>
                          解绑会阻止该设备后续访问业务服务，不会删除本机文件。此处不提供重新绑定操作。
                        </p>
                      </>
                    ),
                    okText: "确认解绑",
                    cancelText: "取消",
                    okButtonProps: { danger: true },
                    onOk: async () => {
                      if (
                        !(await action.run(
                          () =>
                            serviceRequest("/v1/admin/devices/revoke", {
                              id: row.id,
                            }),
                          "设备已解绑",
                        ))
                      )
                        throw new Error("解绑失败");
                    },
                  })
                }
              >
                解绑设备
              </Button>
            ),
          },
        ]}
      />
    </section>
  );
}

function UserActivity({
  userId,
  kind,
}: {
  userId: string;
  kind: "devices" | "audit" | "auth-audit";
}) {
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({
    [kind === "devices" ? "ownerId" : "targetId"]: userId,
    limit: "10",
    offset: String((page - 1) * 10),
  });
  const request = useQuery({
    queryKey: ["admin", kind, params.toString()],
    queryFn: () =>
      serviceRequest<AdminList<AdminDevice | AuditRow>>(
        "/v1/admin/" + kind + "/list?" + params,
      ),
  });
  if (request.error)
    return (
      <Alert
        type="error"
        title="关联记录读取失败"
        description={request.error.message}
      />
    );
  const pagination = {
    current: page,
    total: request.data?.total || 0,
    pageSize: 10,
    onChange: setPage,
    showSizeChanger: false,
  };
  if (kind === "devices")
    return (
      <Table<AdminDevice>
        rowKey="id"
        size="small"
        dataSource={request.data?.items as AdminDevice[]}
        loading={request.isLoading}
        pagination={pagination}
        columns={[
          { title: "设备名称", dataIndex: "name" },
          { title: "平台", dataIndex: "platform" },
          { title: "最近在线", dataIndex: "lastSeenAt", render: dateTime },
          {
            title: "状态",
            render: (_, r) => (r.revoked ? "已解绑" : "已绑定"),
          },
        ]}
      />
    );
  return (
    <Table<AuditRow>
      rowKey="id"
      size="small"
      dataSource={request.data?.items as AuditRow[]}
      loading={request.isLoading}
      pagination={pagination}
      columns={[
        { title: "时间", dataIndex: "createdAt", render: dateTime },
        {
          title: "操作",
          render: (_, r) => auditActionLabels[r.action] || r.action,
        },
        {
          title: "操作人",
          render: (_, r) => r.actor?.name || r.actorId || "系统",
        },
        {
          title: "结果",
          render: (_, r) =>
            ({ failed: "失败", succeeded: "成功", started: "已开始" })[
              r.status || r.details?.result || ""
            ] || "—",
        },
        {
          title: "原因",
          render: (_, r) =>
            r.reason || r.details?.reason || r.details?.note || "—",
        },
      ]}
    />
  );
}

function UserDetail() {
  const { params, setParams } = useAdminParams();
  const userId = params.get("userId") || "";
  const query = useQuery({
    queryKey: ["admin", "user", userId],
    ...accountNameRefresh,
    enabled: !!userId,
    queryFn: () => unwrap(auth.admin.getUser({ query: { id: userId } })),
  });
  const user = query.data;
  const detail = useQuery({
    queryKey: ["admin", "governance-profile", userId],
    enabled: !!userId,
    queryFn: () =>
      serviceRequest<{
        storeName: string;
        storeId: string;
        managedName: string;
        planType: string;
        archivedAt: string | null;
      }>("/v1/governance/profile?userId=" + encodeURIComponent(userId)),
    retry: false,
  });
  return (
    <Drawer
      rootClassName="admin-detail-drawer"
      title="用户详情"
      width="min(1120px,96vw)"
      open={!!userId}
      onClose={() => setParams({ userId: undefined }, false)}
    >
      {query.isPending && <Spin tip="正在读取用户…" />}
      {query.error && (
        <Alert
          type="error"
          showIcon
          title="无法读取用户详情"
          description={query.error.message}
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {user && (
        <>
          <div className="admin-detail-summary">
            <strong>{user.name || "未命名用户"}</strong>
            <Tag color={user.banned ? "default" : "green"}>
              {detail.data?.archivedAt
                ? "已归档"
                : user.banned
                  ? "已停用"
                  : "正常"}
            </Tag>
            <Tag
              color={(user.role || "").includes("admin") ? "purple" : "blue"}
            >
              {detail.data?.managedName
                ? "门店管理员"
                : roleLabel(user.role || "user")}
            </Tag>
          </div>
          <Descriptions
            bordered
            column={1}
            size="small"
            items={[
              {
                key: "name",
                label: "用户姓名",
                children: user.name || "未命名用户",
              },
              { key: "email", label: "登录账号", children: user.email },
              {
                key: "store",
                label: "账号归属",
                children: detail.error
                  ? "归属信息加载失败"
                  : detail.data?.storeName ||
                    (detail.data?.planType === "personal"
                      ? "个人客户"
                      : "未归属门店"),
              },
              ...(detail.data?.managedName
                ? [
                    {
                      key: "managed",
                      label: "管理门店",
                      children: detail.data.managedName,
                    },
                  ]
                : []),
              {
                key: "role",
                label: "角色",
                children: detail.data?.managedName
                  ? "门店管理员"
                  : roleLabel(user.role || "user"),
              },
              {
                key: "state",
                label: "账号状态",
                children: detail.data?.archivedAt
                  ? "已归档"
                  : user.banned
                    ? "已停用"
                    : "正常",
              },
              ...(user.banned
                ? [
                    {
                      key: "reason",
                      label: "停用原因",
                      children: user.banReason || "未记录原因",
                    },
                  ]
                : []),
              {
                key: "created",
                label: "创建时间",
                children: dateTime(String(user.createdAt)),
              },
              {
                key: "id",
                label: "用户编号",
                children: <Typography.Text copyable>{user.id}</Typography.Text>,
              },
            ]}
          />
          <h3 className="admin-detail-heading">关联记录</h3>
          <Space wrap>
            <Link
              to={`/admin/users?tab=devices&ownerId=${encodeURIComponent(user.id)}`}
            >
              <Button>查看该用户设备</Button>
            </Link>
            <Link to={`/admin/tasks?ownerId=${encodeURIComponent(user.id)}`}>
              <Button>查看该用户任务</Button>
            </Link>
            <Link
              to={`/admin/audit?tab=account&targetId=${encodeURIComponent(user.id)}`}
            >
              <Button>查看账号操作记录</Button>
            </Link>
            <Link
              to={
                "/admin/audit?tab=business&targetId=" +
                encodeURIComponent(user.id)
              }
            >
              <Button>查看业务操作记录</Button>
            </Link>
          </Space>
          <Tabs
            key={user.id}
            defaultActiveKey="credits"
            destroyOnHidden
            items={[
              {
                key: "credits",
                label: "积分流水",
                children: (
                  <>
                    <h3 className="admin-detail-heading">个人积分明细</h3>
                    <CreditReports ownerId={user.id} initialView="entries" />
                  </>
                ),
              },
              {
                key: "devices",
                label: "用户设备",
                children: <UserActivity userId={user.id} kind="devices" />,
              },
              {
                key: "audit",
                label: "业务操作",
                children: <UserActivity userId={user.id} kind="audit" />,
              },
              {
                key: "auth",
                label: "账号安全",
                children: <UserActivity userId={user.id} kind="auth-audit" />,
              },
            ]}
          />
        </>
      )}
    </Drawer>
  );
}

const validTabs = ["stores", "personal", "all", "devices", "governance"];

export default function AdminUsers({
  currentUser,
  pendingExit,
  setPendingExit,
}: {
  currentUser: SessionUser;
  pendingExit: AdminUser | null;
  setPendingExit: (user: AdminUser | null) => void;
}) {
  const { params } = useAdminParams();
  const rawTab = params.get("tab") || "stores";
  const tab =
    rawTab === "users" ? "all" : validTabs.includes(rawTab) ? rawTab : "stores";

  const ops = useAccountOperations({
    currentUser,
    pendingExit,
    setPendingExit,
  });

  return (
    <>
      {tab === "stores" && (
        <StoresAndEnterpriseTab
          key={params.get("q") || ""}
          initialSearch={params.get("q") || ""}
          ops={ops}
        />
      )}
      {tab === "personal" && <PersonalCustomersTab ops={ops} />}
      {tab === "all" && <AllUsersTab ops={ops} />}
      {tab === "governance" && (
        <AccountGovernance currentId={currentUser.userId} />
      )}
      {tab === "devices" && <DevicesTable />}
      <UserDetail />
      {ops.renderModals()}
    </>
  );
}

function effectiveStatus(s: StoreRow) {
  return s.status === "active" &&
    s.expiresAt &&
    Date.parse(s.expiresAt) <= Date.now()
    ? "expired"
    : s.status;
}
