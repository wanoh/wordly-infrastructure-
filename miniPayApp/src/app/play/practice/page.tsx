import { stubPage } from '../../../components/stub-page';

const stub = stubPage('practice', { auth: true });
export const generateMetadata = stub.generateMetadata;
export default stub.Page;
