export type PortalRole = "store_owner" | "agent" | "bd";
export type PlanType = "enterprise" | "personal";
export type Fen = string;
export interface RegionQuota {
  cityCode: string;
  cityName: string;
  maxAgents: number;
  activeAgents: number;
  remainingSlots: number;
  note: string;
  createdAt: string;
  updatedAt: string;
}
export interface PartnerRow {
  id: string;
  userId: string;
  partnerType: "agent" | "bd";
  displayName: string;
  phone: string;
  cityCode: string;
  parentBdId: string;
  status: "active" | "disabled";
  note: string;
  joinedAt: string;
  expiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface StoreRow {
  expiryMode?: string;
  outputTarget?: number;
  monthlyTarget?: number;
  poolEnabled?: boolean;
  poolAvailable?: number;
  poolHeld?: number;
  ownerExpiresAt?: string | null;
  id: string;
  name: string;
  cityCode: string;
  cityName?: string;
  ownerUserId: string;
  agentId: string;
  bdId: string;
  referrerUserId: string;
  seatLimit: number;
  seatsUsed: number;
  status: "pending" | "active" | "disabled" | "expired";
  expiresAt: string | null;
  activatedAt: string | null;
  produced7: number;
  produced30: number;
  producedThisMonth: number;
  published7: number;
  published30: number;
  monthTopupFen?: Fen;
  note: string;
  createdAt: string;
  updatedAt: string;
}
export interface AccountProfile {
  expiryMode?: string;
  storeUntil?: string | null;
  userId: string;
  name: string;
  email: string;
  role?: string;
  banned?: boolean;
  planType: PlanType;
  storeId: string;
  storeName: string;
  agentId: string;
  bdId: string;
  bdName?: string;
  referrerUserId: string;
  expiresAt: string | null;
  createdAt?: string | null;
  openGrantDone: boolean;
  purchased?: number;
  granted?: number;
  isStoreOwner?: boolean;
  isAgent?: boolean;
  isBd?: boolean;
}
export interface OrderRow {
  id: string;
  orderType:
    | "personal_renew"
    | "store_renew"
    | "store_topup"
    | "seat_purchase"
    | "credit_topup"
    | "agent_fee"
    | "store_deploy"
    | "personal_annual";
  targetType: "user" | "store" | "partner";
  targetId: string;
  targetName: string;
  amountFen: Fen;
  creditsGranted: number;
  creditLotId: string;
  status: "activated" | "refunded";
  payNote: string;
  operatorId: string;
  metadata: Record<string, unknown>;
  activatedAt: string;
  refundedAt: string | null;
  createdAt: string;
}
export interface CommissionEventRow {
  beneficiaryName: string;
  storeName: string;
  sourceUserName: string;
  id: string;
  orderId: string;
  eventType:
    | "agent_tier_bonus"
    | "bd_signup_bonus"
    | "topup_rev_share"
    | "video_rev_share"
    | "referral_credits"
    | "refund_clawback";
  beneficiaryRole: PortalRole | "referrer";
  beneficiaryUserId: string;
  billingMonth: string;
  amountFen: Fen;
  creditAmount: number;
  rateBps: number;
  storeId: string;
  sourceUserId: string;
  settlementItemId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}
export interface SettlementBatch {
  id: string;
  billingMonth: string;
  status: "draft" | "confirmed" | "paid";
  totalGrossFen: Fen;
  totalAdjustFen: Fen;
  totalNetFen: Fen;
  operatorId: string;
  confirmedAt: string | null;
  paidAt: string | null;
  note: string;
  createdAt: string;
  updatedAt: string;
}
export interface SettlementItem {
  id: string;
  batchId: string;
  billingMonth: string;
  beneficiaryUserId: string;
  beneficiaryRole: PortalRole;
  grossFen: Fen;
  adjustFen: Fen;
  adjustNote: string;
  netFen: Fen;
  payoutStatus: "pending" | "paid";
  payoutNote: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface SettlementDetail {
  batch: SettlementBatch;
  items: (SettlementItem & { beneficiaryName: string })[];
  events: CommissionEventRow[];
}
export interface PortalSettlementItem extends SettlementItem {
  batchStatus: SettlementBatch["status"];
}
export interface EffectiveCreditPricing {
  prices: Record<string, number>;
  version: string;
  planType: PlanType;
  creditsPerYuan: number;
}
export interface PortalMe {
  managedStores?: { id: string; name: string }[];
  isAdmin: boolean;
  roles: PortalRole[];
  agent: PartnerRow | null;
  bd: PartnerRow | null;
  ownedStores: Pick<StoreRow, "id" | "name" | "seatLimit" | "expiresAt">[];
}

export type PortalStore = Pick<
  StoreRow,
  | "id"
  | "name"
  | "cityCode"
  | "cityName"
  | "seatLimit"
  | "seatsUsed"
  | "status"
  | "expiresAt"
  | "produced7"
  | "produced30"
  | "outputTarget"
  | "producedThisMonth"
  | "published7"
  | "published30"
  | "monthTopupFen"
>;

export interface PortalOverview {
  storeCount: number;
  accountCount: number;
  produced7: number;
  produced30: number;
  producedThisMonth: number;
  published7: number;
  published30: number;
  zeroOutputStores7d: number;
  monthTopupFen: Fen;
  monthCommissionFen: Fen;
  monthSignupBonusFen: Fen;
  monthRevShareFen: Fen;
  monthPaidVideos?: number;
  unsettledCommissionFen: Fen;
  pendingPayoutFen: Fen;
  paidFen: Fen;
  tierStores: number;
  tierThreshold: number;
  bdAgentCount: number;
  bdStoreCount: number;
  bdPersonalCount: number;
}

export interface PortalStoreMember {
  userId: string;
  name: string;
  email: string;
  expiresAt: string | null;
  isOwner: boolean;
  purchased: number;
  granted: number;
  produced: number;
  producedThisMonth: number;
  published: number;
  lastActiveAt: string | null;
}
