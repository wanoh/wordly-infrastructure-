import { PathParam } from '../../../components/path-param';
import { placeholderParams, stubPage } from '../../../components/stub-page';

// Static export: prebuilt once as `_`; the host rewrites real URLs here (path-segment.ts).
export const dynamicParams = false;
export const generateStaticParams = placeholderParams('handle');

const stub = stubPage('publicProfile', { auth: true, extra: <PathParam index={1} prefix="@" /> });
export const generateMetadata = stub.generateMetadata;
export default stub.Page;
