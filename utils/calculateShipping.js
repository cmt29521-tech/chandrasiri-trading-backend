const SRI_LANKA_DISTRICTS = {
  // Zone 1: Origin (Kurunegala)
  kurunegala: { zone: 1, fee: 350 },

  // Zone 2: Neighboring / Wayamba & Central
  puttalam: { zone: 2, fee: 450 },
  matale: { zone: 2, fee: 450 },
  kandy: { zone: 2, fee: 450 },
  kegalle: { zone: 2, fee: 450 },
  gampaha: { zone: 2, fee: 450 },

  // Zone 3: Western & Main Corridor
  colombo: { zone: 3, fee: 550 },
  kalutara: { zone: 3, fee: 550 },
  ratnapura: { zone: 3, fee: 550 },
  "nuwara eliya": { zone: 3, fee: 550 },
  badulla: { zone: 3, fee: 550 },

  // Zone 4: Far / Outstation
  galle: { zone: 4, fee: 700 },
  matara: { zone: 4, fee: 700 },
  hambantota: { zone: 4, fee: 700 },
  monaragala: { zone: 4, fee: 700 },
  ampara: { zone: 4, fee: 700 },
  batticaloa: { zone: 4, fee: 700 },
  trincomalee: { zone: 4, fee: 700 },
  polonnaruwa: { zone: 4, fee: 700 },
  anuradhapura: { zone: 4, fee: 700 },
  vavuniya: { zone: 4, fee: 700 },
  mannar: { zone: 4, fee: 700 },
  mullaitivu: { zone: 4, fee: 700 },
  kilinochchi: { zone: 4, fee: 700 },
  jaffna: { zone: 4, fee: 700 },
};

const BUS_SURCHARGE_LKR = 500;

function validateSriLankaAddress({ country, district, address }) {
  const normalizedCountry = String(country || "").trim().toLowerCase();
  if (normalizedCountry !== "sri lanka" && normalizedCountry !== "lk") {
    return { ok: false, error: "Delivery is only available within Sri Lanka." };
  }

  const normalizedDistrict = String(district || "").trim().toLowerCase();
  const zoneInfo = SRI_LANKA_DISTRICTS[normalizedDistrict];
  if (!zoneInfo) {
    return { ok: false, error: "Please select a valid Sri Lankan district." };
  }

  if (!String(address || "").trim()) {
    return { ok: false, error: "Delivery address is required." };
  }

  return { ok: true, normalizedDistrict, zoneInfo };
}

function calculateShippingFee({ deliveryMethod, country, district, address }) {
  const addrCheck = validateSriLankaAddress({ country, district, address });
  if (!addrCheck.ok) {
    const err = new Error(addrCheck.error);
    err.statusCode = 400;
    throw err;
  }

  const method = String(deliveryMethod || "").trim().toLowerCase();
  const { zone, fee } = addrCheck.zoneInfo;

  if (method === "bus") {
    return {
      deliveryMethod: "bus",
      zone,
      shippingFee: fee + BUS_SURCHARGE_LKR,
    };
  }

  if (method === "courier") {
    return {
      deliveryMethod: "courier",
      zone,
      shippingFee: fee,
    };
  }

  const err = new Error("Invalid deliveryMethod. Use 'bus' or 'courier'.");
  err.statusCode = 400;
  throw err;
}

module.exports = {
  SRI_LANKA_DISTRICTS,
  BUS_SURCHARGE_LKR,
  validateSriLankaAddress,
  calculateShippingFee,
};