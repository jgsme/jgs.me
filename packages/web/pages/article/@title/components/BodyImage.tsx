import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
// 型だけ。値を import すると drizzle がクライアントの bundle に入る。
import type { MediaSizes } from "@/server/mediaSize";
import {
  bodyImageSources,
  photoImageSources,
  QUOTE_CLIP_IMAGE_WIDTH,
} from "@/utils/bodyImage";

export const MediaSizesContext = createContext<MediaSizes>({});

type Variant = "body" | "quote" | "photo";
type Size = MediaSizes[string];

const sourcesOf = (src: string, variant: Variant, size: Size | undefined) => {
  switch (variant) {
    case "body":
      return bodyImageSources(src, { size });
    case "quote":
      return bodyImageSources(src, { width: QUOTE_CLIP_IMAGE_WIDTH, size });
    case "photo":
      return photoImageSources(src, { size });
  }
};

// 本文の画像。寸法が分かれば width / height で読み込み前から場所を取り、
// 読み終えるまでシマーを敷く。
//
// 呼び側は key={src} を付ける。vike はクライアント遷移でページを描き直すので、
// 無いと同じ位置に来た別の画像が、前の画像の「読み終えた」を引き継ぐ。
export const BodyImage: React.FC<{
  src: string;
  variant: Variant;
  className: string;
}> = ({ src, variant, className }) => {
  const size = useContext(MediaSizesContext)[src];
  const image = sourcesOf(src, variant, size);
  const ref = useRef<HTMLImageElement>(null);
  const [settled, setSettled] = useState(false);
  const settle = () => setSettled(true);

  // hydrate より前に読み終えた (失敗した) 画像は load も error も届かない。
  useEffect(() => {
    if (ref.current?.complete) setSettled(true);
  }, []);

  // 場所が取れていなければ敷く先が無い。読み終えたら外すのは、透過 PNG の
  // 透けた所に残って見えるため。
  const shimmer = image.width !== undefined && !settled;

  return (
    <img
      ref={ref}
      src={image.src}
      srcSet={image.srcSet}
      sizes={image.sizes}
      width={image.width}
      height={image.height}
      alt=""
      className={shimmer ? `${className} image-shimmer` : className}
      loading="lazy"
      decoding="async"
      onLoad={settle}
      onError={settle}
    />
  );
};
