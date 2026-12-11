export const clubIdentity = {
  name: "Fr3sh FC",
  id: "55725",
  platform: "common-gen5",
  edition: "FC27",
  stadium: "Tierra Fr3sh",
  regionId: "4407629",
  teamId: "1386",
} as const;

export const clubBootstrapSnapshot = {
  source: "owner-supplied bootstrap identity; not a live EA response",
  ...clubIdentity,
  kit: {
    kitId: "11354112",
    seasonalTeamId: "132538",
    seasonalKitId: "1085751296",
    selectedKitType: 1,
    customKitId: "7527",
    customAwayKitId: "7625",
    customThirdKitId: "7521",
    customKeeperKitId: "5022",
    dCustomKit: 1,
    crestAssetId: "99160525",
    homeColors: [592653, 14356498, 15245824, 15921906],
    awayColors: [1259893, 14356498, 15921906, 15921906],
    thirdColors: [15921906, 13914459, 216428, 216428],
    crestColor: 13179675,
    colorInterpretation: "candidate packed RGB; not visually verified",
  },
  eaAggregateSnapshot: {
    gamesPlayed: 265,
    wins: 101,
    losses: 126,
    ties: 38,
    goals: 768,
    goalsAgainst: 821,
    cleanSheets: 27,
    gamesPlayedPlayoff: 15,
    points: 141,
    reputationtier: 2,
    promotions: 10,
    relegations: 8,
    bestDivision: 3,
    currentDivision: 7,
    scope: "owner-supplied EA snapshot; not an archived-match total",
  },
} as const;

export type KitColorFields = {
  kitColor1?: unknown;
  kitColor2?: unknown;
  kitColor3?: unknown;
  kitColor4?: unknown;
  kitAColor1?: unknown;
  kitAColor2?: unknown;
  kitAColor3?: unknown;
  kitAColor4?: unknown;
  kitThrdColor1?: unknown;
  kitThrdColor2?: unknown;
  kitThrdColor3?: unknown;
  kitThrdColor4?: unknown;
  crestColor?: unknown;
};

export type KitPalette = {
  home: (string | null)[];
  away: (string | null)[];
  third: (string | null)[];
  crest: string | null;
};

export function packedRgbToHex(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 0xffffff
  ) {
    throw new RangeError("Packed RGB color must be an integer from 0 to 16777215.");
  }

  return `#${value.toString(16).padStart(6, "0").toUpperCase()}`;
}

export function mapEaKitPalette(fields: KitColorFields): KitPalette {
  return {
    home: [
      packedRgbToHex(fields.kitColor1),
      packedRgbToHex(fields.kitColor2),
      packedRgbToHex(fields.kitColor3),
      packedRgbToHex(fields.kitColor4),
    ],
    away: [
      packedRgbToHex(fields.kitAColor1),
      packedRgbToHex(fields.kitAColor2),
      packedRgbToHex(fields.kitAColor3),
      packedRgbToHex(fields.kitAColor4),
    ],
    third: [
      packedRgbToHex(fields.kitThrdColor1),
      packedRgbToHex(fields.kitThrdColor2),
      packedRgbToHex(fields.kitThrdColor3),
      packedRgbToHex(fields.kitThrdColor4),
    ],
    crest: packedRgbToHex(fields.crestColor),
  };
}

export const bootstrapKitPalette = mapEaKitPalette({
  kitColor1: 592653,
  kitColor2: 14356498,
  kitColor3: 15245824,
  kitColor4: 15921906,
  kitAColor1: 1259893,
  kitAColor2: 14356498,
  kitAColor3: 15921906,
  kitAColor4: 15921906,
  kitThrdColor1: 15921906,
  kitThrdColor2: 13914459,
  kitThrdColor3: 216428,
  kitThrdColor4: 216428,
  crestColor: 13179675,
});
