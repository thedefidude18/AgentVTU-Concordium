export const SERVICE_CAPABILITY_MAP = Object.freeze({
  airtime: "airtime_recharge",
  data: "airtime_recharge",
  electricity: "bill_payments",
  cable: "bill_payments",
  internet: "bill_payments",
  betting: "bill_payments",
  giftcard: "gift_cards",
});

export const SERVICE_PROVIDERS = Object.freeze({
  airtime: ["MTN", "Airtel", "Glo", "9mobile"],
  data: ["MTN", "Airtel", "Glo", "9mobile"],
  electricity: ["AEDC", "Eko Electric", "Ikeja Electric", "IBEDC"],
  cable: ["DStv", "GOtv", "StarTimes"],
  betting: ["Bet9ja", "SportyBet", "BetKing", "1xBet"],
  internet: ["Smile", "Spectranet", "FibreOne"],
  giftcard: ["Amazon", "Apple", "Steam", "PlayStation", "Netflix"],
});
