// Build-time public configuration. Declared so `process.env.NEXT_PUBLIC_*` keeps dot access
// (Next inlines only that form into client bundles).
declare namespace NodeJS {
  interface ProcessEnv {
    readonly NEXT_PUBLIC_DEPLOY_ENV?: string;
    readonly NEXT_PUBLIC_API_ORIGIN?: string;
    readonly NEXT_PUBLIC_CHAIN_ID?: string;
    readonly NEXT_PUBLIC_WEBAPP_URL?: string;
    readonly NEXT_PUBLIC_MINIPAY_DOWNLOAD_URL?: string;
    readonly NEXT_PUBLIC_OPERATOR_NAME?: string;
    readonly NEXT_PUBLIC_SUPPORT_EMAIL?: string;
    readonly NEXT_PUBLIC_SUPPORT_TELEGRAM_URL?: string;
    readonly NEXT_PUBLIC_SUPPORT_WHATSAPP_URL?: string;
    readonly NEXT_PUBLIC_ALLOW_INJECTED_WALLETS?: string;
    readonly NEXT_PUBLIC_PROOF_FEE_CURRENCY?: string;
    readonly NEXT_PUBLIC_INVITE_URL_TEMPLATE?: string;
    readonly NEXT_PUBLIC_EXPLORER_TX_URL?: string;
  }
}
