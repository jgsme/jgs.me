import React from "react";
import { useData } from "vike-react/useData";
import type data from "./+data";
import { AdventGrid } from "./components/AdventGrid";
import { AdventScene } from "./components/AdventScene";

type Data = Awaited<ReturnType<typeof data>>;

// 素の暦を SSR で出し、描ける端末ではその上に WebGPU のシーンを重ねる。
const Page = () => {
  const d = useData<Data>();
  return (
    // vike はクライアント遷移でページを key 無しで描き直す。年で key しないと、
    // 別の年に移っても開いた状態 (opened) や光を当てた日が前の年のまま残る。
    <AdventScene key={d.year} year={d.year} lead={d.lead} days={d.days}>
      <AdventGrid year={d.year} lead={d.lead} days={d.days} />
    </AdventScene>
  );
};

export default Page;
