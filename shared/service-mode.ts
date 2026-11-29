export const serviceModes = ['LOGISTICS', 'COMMERCIAL'] as const;
export type ServiceMode = typeof serviceModes[number];
export const serviceModeLabels: Record<ServiceMode, string> = {
    LOGISTICS: 'Logística y distribución',
    COMMERCIAL: 'Comercial y fulfillment',
};
