export const CNGN_LOGO = "/assets/brands/cngn.png";

export const MOBILE_NETWORK_BRANDS = Object.freeze({
  MTN: { name: "MTN", logo: "/assets/brands/mtn.jpg" },
  Airtel: { name: "Airtel", logo: "/assets/brands/airtel.png" },
  Glo: { name: "Glo", logo: "/assets/brands/glo.jpg" },
  // VTPass still expects the legacy 9mobile provider key for the T2 network.
  "9mobile": { name: "T2", detail: "9mobile", logo: "/assets/brands/9mobile.png" },
});

export function mobileNetworkLabel(provider) {
  const brand = MOBILE_NETWORK_BRANDS[provider];
  return brand ? (brand.detail ? `${brand.name} · ${brand.detail}` : brand.name) : provider;
}
