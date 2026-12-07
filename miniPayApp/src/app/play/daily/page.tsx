import { stubPage } from '../../../components/stub-page';

const stub = stubPage('daily', { auth: true });
export const generateMetadata = stub.generateMetadata;
export default stub.Page;
