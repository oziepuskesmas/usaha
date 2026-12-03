(function () {
  const hasSwal = () => typeof window.Swal !== "undefined";

  window.notifySuccess = function (title, text) {
    if (!hasSwal()) {
      alert(text ? `${title}\n${text}` : title);
      return Promise.resolve({ isConfirmed: true });
    }
    return window.Swal.fire({
      icon: "success",
      title,
      text: text || "",
      background: "#131317",
      color: "#f4f4f5",
      confirmButtonColor: "#05df72",
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyError = function (title, text) {
    if (!hasSwal()) {
      alert(text ? `${title}\n${text}` : title);
      return Promise.resolve({ isConfirmed: true });
    }
    return window.Swal.fire({
      icon: "error",
      title,
      text: text || "",
      background: "#131317",
      color: "#f4f4f5",
      confirmButtonColor: "#356eff",
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyToast = function (icon, title) {
    if (!hasSwal()) return Promise.resolve();
    return window.Swal.fire({
      toast: true,
      position: "top-end",
      icon: icon || "info",
      title,
      showConfirmButton: false,
      timer: 2600,
      timerProgressBar: true,
      background: "#131317",
      color: "#f4f4f5",
      customClass: { popup: "enco-swal-popup" }
    });
  };

  window.notifyConfirm = function (title, text, confirmButtonText = "Ya, Lanjutkan") {
    if (!hasSwal()) {
      return Promise.resolve({ isConfirmed: confirm(text ? `${title}\n${text}` : title) });
    }
    return window.Swal.fire({
      icon: "warning",
      title,
      text: text || "",
      showCancelButton: true,
      confirmButtonText,
      cancelButtonText: "Batal",
      background: "#131317",
      color: "#f4f4f5",
      confirmButtonColor: "#356eff",
      cancelButtonColor: "#27272a",
      customClass: { popup: "enco-swal-popup" }
    });
  };
})();
