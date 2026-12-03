export { prisma } from './prisma/client.js';
export { BrandService } from './brand/brand.service.js';
export type { RegisterBrandInput } from './brand/brand.service.js';
export { ApprovalService } from './approval/approval.service.js';
export { ContentPipelineService } from './pipeline/pipeline.service.js';
export {
  BrandContext,
  BrandScopedContentRepository,
  CrossBrandAccessError,
} from './common/tenancy/brand-scoped.repository.js';
export {
  brandService,
  seedBrands,
  buildPipelineForBrand,
  buildAgentPipelineForBrand,
  socialConnectionService,
} from './bootstrap.js';
export {
  SocialConnectionService,
  CONNECTABLE_PLATFORMS,
} from './integration/social-connection.service.js';
export type {
  ConnectablePlatform,
  SocialConnectionStatus,
  SocialConnectionView,
} from './integration/social-connection.service.js';
