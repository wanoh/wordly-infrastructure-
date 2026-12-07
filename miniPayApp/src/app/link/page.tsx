import { stubPage } from '../../components/stub-page';

const stub = stubPage('link', { auth: true });
export const generateMetadata = stub.generateMetadata;
export default stub.Page;
