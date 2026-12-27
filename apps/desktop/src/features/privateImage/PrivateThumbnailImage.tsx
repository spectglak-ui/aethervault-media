import { useEffect, useState } from "react";
import { getCachedPrivateThumb } from "./privateThumbCache";

interface PrivateThumbnailImageProps {
  /** `privateImageApi.getThumbnail` ou `.getAlbumCover`, déjà lié à son
   * identifiant — ce composant ne connaît volontairement ni fichier ni
   * dossier, uniquement "comment obtenir une chaîne base64". */
  fetchThumbnail: () => Promise<string | null>;
  /** Clé de cache stable (ex. `img:12` ou `album:5`) pour éviter les
   * appels IPC répétés lors de la pagination. */
  cacheKey?: string;
  alt: string;
  className?: string;
}

/**
 * Charge une vignette chiffrée du coffre à la demande (doc §6.4 quater) et
 * l'affiche directement comme URI `data:image/jpeg;base64,...` — pas de
 * `Blob`/`URL.createObjectURL` à gérer ni à révoquer. Un espace réservé
 * neutre s'affiche pendant le chargement ou si aucune vignette n'existe
 * (fichier pas encore scanné, ou décodage ayant échoué côté serveur).
 */
export function PrivateThumbnailImage({
  fetchThumbnail,
  cacheKey,
  alt,
  className,
}: PrivateThumbnailImageProps) {
  const [base64, setBase64] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loader = cacheKey
      ? getCachedPrivateThumb(cacheKey, fetchThumbnail)
      : fetchThumbnail();
    loader.then((data) => {
      if (!cancelled) setBase64(data);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  if (!base64) {
    return <div className={["avm-private-thumb avm-private-thumb--empty", className].filter(Boolean).join(" ")} />;
  }

  return (
    <img
      src={`data:image/jpeg;base64,${base64}`}
      alt={alt}
      className={["avm-private-thumb", className].filter(Boolean).join(" ")}
    />
  );
}
