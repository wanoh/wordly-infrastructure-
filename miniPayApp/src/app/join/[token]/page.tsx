import { placeholderParams, stubPage } from '../../../components/stub-page';

// Static export: prebuilt once as `_`; the host rewrites real URLs here (path-segment.ts).
export const dynamicParams = false;
export const generateStaticParams = placeholderParams('token');

const stub = stubPage('joinInvite', { auth: true });
export const generateMetadata = stub.generateMetadata;
export default stub.Page;
