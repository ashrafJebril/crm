import {
  BODY_MAX,
  HEADLINE_MAX,
  URL_MAX,
  adAccountIdOf,
  creativeLink,
  parseDmReferral,
  parseMetaReferral,
  parseZernioDmReferral,
  parseZernioReferral,
} from "./referral";

const META = {
  source_url: "https://fb.me/abc",
  source_id: "120210000000001",
  source_type: "ad",
  body: "Spring sale body",
  headline: "Spring sale",
  media_type: "image",
  image_url: "https://scontent.xx.fbcdn.net/v/t45/img.jpg?oh=1",
  ctwa_clid: "ARAkLkA8rmlFeiCktEJQ",
  welcome_message: { text: "Hi! How can we help?" },
};

describe("parseMetaReferral", () => {
  it("keeps every field exactly as sent", () => {
    expect(parseMetaReferral(META)).toEqual({
      sourceId: "120210000000001",
      sourceType: "ad",
      headline: "Spring sale",
      body: "Spring sale body",
      mediaType: "image",
      mediaUrl: META.image_url,
      videoUrl: null,
      sourceUrl: "https://fb.me/abc",
      welcomeText: "Hi! How can we help?",
      ctwaClid: "ARAkLkA8rmlFeiCktEJQ",
      names: null,
    });
  });

  it("absent referral fields stay null (Status placement)", () => {
    const r = parseMetaReferral({ source_id: "1", source_type: "ad", media_type: "image" });
    expect(r).toMatchObject({ ctwaClid: null, mediaUrl: null, welcomeText: null, headline: null, body: null, sourceUrl: null });
  });

  it("drops over-long and non-https values to null, never truncating", () => {
    const r = parseMetaReferral({
      ...META,
      headline: "h".repeat(HEADLINE_MAX + 1),
      body: "b".repeat(BODY_MAX + 1),
      source_url: "http://fb.me/abc",
      image_url: `https://x.fbcdn.net/${"a".repeat(URL_MAX)}`,
      ctwa_clid: 42,
    });
    expect(r).toMatchObject({ headline: null, body: null, sourceUrl: null, mediaUrl: null, ctwaClid: null });
  });

  it("a referral without source_id is dropped with a key", () => {
    const keys: string[] = [];
    expect(parseMetaReferral({ ...META, source_id: undefined }, (k) => keys.push(k))).toBeNull();
    expect(keys).toEqual(["referral_missing_source_id"]);
    expect(parseMetaReferral(undefined)).toBeNull();
    expect(parseMetaReferral("x")).toBeNull();
  });

  it("other source types are kept verbatim; junk is refused", () => {
    expect(parseMetaReferral({ ...META, source_type: "post" })?.sourceType).toBe("post");
    expect(parseMetaReferral({ ...META, source_type: "Ad; DROP" })).toBeNull();
  });
});

describe("creativeLink", () => {
  it("image → image_url, video → thumbnail_url", () => {
    expect(creativeLink({ media_type: "image", image_url: "https://a.fbcdn.net/i.jpg", thumbnail_url: "https://a.fbcdn.net/t.jpg" })).toBe(
      "https://a.fbcdn.net/i.jpg",
    );
    expect(creativeLink({ media_type: "video", image_url: "https://a.fbcdn.net/i.jpg", thumbnail_url: "https://a.fbcdn.net/t.jpg" })).toBe(
      "https://a.fbcdn.net/t.jpg",
    );
    expect(creativeLink({ media_type: "video" })).toBeNull();
  });
  it("a video referral stores its thumbnail and its video link", () => {
    const r = parseMetaReferral({ ...META, media_type: "video", image_url: undefined, thumbnail_url: "https://v.fbcdn.net/t.jpg", video_url: "https://v.fbcdn.net/v.mp4" });
    expect(r).toMatchObject({ mediaType: "video", mediaUrl: "https://v.fbcdn.net/t.jpg", videoUrl: "https://v.fbcdn.net/v.mp4" });
  });
});

describe("parseZernioReferral", () => {
  const ad = (over: Record<string, unknown> = {}) => ({
    adId: "120210000000001",
    name: "Spring sale",
    synced: false,
    campaignName: "C",
    adSetName: "S",
    adAccountId: "998877",
    ...over,
  });

  it("zernio unsynced ad name is not stored", () => {
    const r = parseZernioReferral({ metadata: { referral: META, ad: ad() } });
    expect(r?.names).toBeNull();
    expect(r?.headline).toBe("Spring sale");
  });

  it("synced names and the ad account are taken", () => {
    const r = parseZernioReferral({ metadata: { referral: META, ad: ad({ synced: true, name: "Real ad name" }) } });
    expect(r?.names).toEqual({ adName: "Real ad name", adSetName: "S", campaignName: "C", adAccountId: "act_998877" });
  });

  it("reads root metadata and message.metadata", () => {
    expect(parseZernioReferral({ metadata: { referral: META } })?.sourceId).toBe("120210000000001");
    expect(parseZernioReferral({ message: { metadata: { referral: META } } })?.sourceId).toBe("120210000000001");
    // A root metadata without attribution does not hide message.metadata.
    expect(parseZernioReferral({ metadata: { buttonPayload: "x" }, message: { metadata: { referral: META } } })?.sourceId).toBe(
      "120210000000001",
    );
    expect(parseZernioReferral({ message: { metadata: { buttonPayload: "x" } } })).toBeNull();
    expect(parseZernioReferral({})).toBeNull();
  });

  it("an ad-only metadata.ad is a referral only on conversation.started", () => {
    const meta = { ad: ad() };
    expect(parseZernioReferral({ event: "message.received", metadata: meta })).toBeNull();
    expect(parseZernioReferral({ type: "message.received", message: { metadata: meta } })).toBeNull();
    expect(parseZernioReferral({ event: "conversation.started", metadata: meta })).toMatchObject({
      sourceId: "120210000000001",
      sourceType: "ad",
      headline: null,
    });
  });

  it("falls back to metadata.ad.adId when the referral has no source_id", () => {
    const r = parseZernioReferral({ metadata: { referral: { ...META, source_id: undefined, source_type: undefined }, ad: ad() } });
    expect(r).toMatchObject({ sourceId: "120210000000001", sourceType: "ad" });
  });

  it("names of a different ad are never attached", () => {
    const r = parseZernioReferral({ metadata: { referral: META, ad: ad({ synced: true, adId: "999" }) } });
    expect(r?.names).toBeNull();
  });
});

/** Meta's click-to-Messenger example shape (also Zernio's verbatim `metadata.referral`). */
const DM = {
  ref: "spring",
  ad_id: "23850000000000001",
  source: "ADS",
  type: "OPEN_THREAD",
  referer_uri: "https://m.facebook.com/somewhere",
  ads_context_data: {
    ad_title: "Red Luxury abaya",
    photo_url: "https://scontent.xx.fbcdn.net/v/red.jpg?oh=1",
    post_id: "1000000000_2000000000",
  },
};

describe("parseDmReferral", () => {
  it("maps the Messenger shape: ad_id, ad_title and photo_url, nothing invented", () => {
    expect(parseDmReferral(DM)).toEqual({
      sourceId: "23850000000000001",
      sourceType: "ad",
      headline: "Red Luxury abaya",
      body: null,
      mediaType: "image",
      mediaUrl: DM.ads_context_data.photo_url,
      videoUrl: null,
      sourceUrl: null,
      welcomeText: null,
      ctwaClid: null,
      names: null,
    });
  });

  it("a video ad keeps its video link and never shows the video as the image", () => {
    const r = parseDmReferral({ ...DM, ads_context_data: { ad_title: "V", video_url: "https://video.xx.fbcdn.net/v.mp4" } });
    expect(r).toMatchObject({ mediaType: "video", mediaUrl: null, videoUrl: "https://video.xx.fbcdn.net/v.mp4" });
  });

  it("without ad_id, the ad's post id is kept as a post source", () => {
    expect(parseDmReferral({ ...DM, ad_id: undefined })).toMatchObject({ sourceId: "1000000000_2000000000", sourceType: "post" });
  });

  it("with neither ad_id nor post_id it is dropped with a key", () => {
    const keys: string[] = [];
    expect(parseDmReferral({ source: "ADS", type: "OPEN_THREAD", ads_context_data: { ad_title: "x" } }, (k) => keys.push(k))).toBeNull();
    expect(keys).toEqual(["referral_missing_source_id"]);
  });

  it("an m.me / ig.me link or shortlink is not an ad", () => {
    expect(parseDmReferral({ ...DM, source: "SHORTLINK" })).toBeNull();
    expect(parseDmReferral({ ...DM, source: "IGME-SOURCE-LINK" })).toBeNull();
    expect(parseDmReferral(undefined)).toBeNull();
    expect(parseDmReferral("x")).toBeNull();
  });

  it("drops junk ids, over-long titles and non-https links to null", () => {
    expect(parseDmReferral({ ...DM, ad_id: "1; DROP", ads_context_data: {} })).toBeNull();
    const r = parseDmReferral({
      ...DM,
      ads_context_data: { ad_title: "t".repeat(HEADLINE_MAX + 1), photo_url: "http://x.fbcdn.net/a.jpg", video_url: 7 },
    });
    expect(r).toMatchObject({ headline: null, mediaUrl: null, videoUrl: null, mediaType: null });
  });

  it("a CTWA-shaped referral is not a DM referral", () => {
    expect(parseDmReferral(META)).toBeNull();
  });
});

describe("parseZernioDmReferral", () => {
  it("reads metadata.referral at the root or under message", () => {
    expect(parseZernioDmReferral({ metadata: { referral: DM } })?.sourceId).toBe(DM.ad_id);
    expect(parseZernioDmReferral({ message: { metadata: { referral: DM } } })?.sourceId).toBe(DM.ad_id);
    expect(parseZernioDmReferral({ metadata: { quickReply: "x" } })).toBeNull();
  });

  it("has no ad-only path", () => {
    expect(parseZernioDmReferral({ event: "conversation.started", metadata: { ad: { adId: DM.ad_id, synced: true, name: "n" } } })).toBeNull();
  });

  it("takes Zernio's synced names only for the same ad", () => {
    const named = parseZernioDmReferral({ metadata: { referral: DM, ad: { adId: DM.ad_id, synced: true, name: "Red Luxury" } } });
    expect(named?.names).toMatchObject({ adName: "Red Luxury" });
    expect(parseZernioDmReferral({ metadata: { referral: DM, ad: { adId: "999", synced: true, name: "Other" } } })?.names).toBeNull();
    expect(parseZernioDmReferral({ metadata: { referral: DM, ad: { adId: DM.ad_id, synced: false, name: "Headline" } } })?.names).toBeNull();
  });
});

describe("adAccountIdOf", () => {
  it("normalises to act_<digits>", () => {
    expect(adAccountIdOf("act_1")).toBe("act_1");
    expect(adAccountIdOf("1")).toBe("act_1");
    expect(adAccountIdOf(12)).toBe("act_12");
    expect(adAccountIdOf("x1")).toBeNull();
    expect(adAccountIdOf(null)).toBeNull();
  });
});
