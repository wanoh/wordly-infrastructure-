import { stubPage } from '../../components/stub-page';

const stub = stubPage('profile', { auth: true });
export const generateMetadata = stub.generateMetadata;
export default stub.Page;
