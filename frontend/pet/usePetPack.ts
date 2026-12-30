import { useEffect, useState } from "react";
import {
  resolvePetPack,
  releasePetPack,
  type PetPack,
  type ResolvedPetPack,
} from "../api/packs";

export function usePetPack(
  selected?: PetPack,
  onError: (message: string) => void = console.error,
) {
  const [pack, setPack] = useState<ResolvedPetPack>();
  useEffect(() => {
    setPack(undefined);
    if (!selected) return;
    let current = true;
    let resolved: ResolvedPetPack | undefined;
    void resolvePetPack(selected).then(
      (value) => {
        if (!current) {
          releasePetPack(value);
          return;
        }
        resolved = value;
        setPack(value);
      },
      (error) => {
        if (current) onError(String(error));
      },
    );
    return () => {
      current = false;
      if (resolved) releasePetPack(resolved);
    };
  }, [onError, selected]);
  return pack;
}
