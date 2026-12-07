import { placeholderParams, stubPage } from '../../../components/stub-page';

// Static export: prebuilt once as `_`; the host rewrites real URLs here (path-segment.ts).
export const dynamicParams = false;
export const generateStaticParams = placeholderParams('code');

const stub = stubPage('roomInvite', { auth: true });
export const generateMetadata = stub.generateMetadata;
export default stub.Page;
